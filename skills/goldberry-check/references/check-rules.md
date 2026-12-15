# Check rules

Each row: meaning, typical root cause, the fix pattern, the anti-pattern ("never like this"). All fixes happen in app code unless stated.

## guard — runs first, blocks everything

| Rule | Severity | Meaning | Typical root cause | Fix pattern | Never like this |
|---|---|---|---|---|---|
| `guard.gold-and-app-mixed` | error | The changeset edits both protected gold paths (`gold/**` including `gold/unit/**`, and `gold/manifest.json`) and app code in one change (P3). | Implementer added a test or tweaked a baseline while fixing the bug. | Split into two MRs: the gold-only change (pinned test, baseline, standard update) reviewed by the standard owner, and the app-only change. | Sneaking the gold edit into the app MR, or deleting the gold file to "clean up". |
| `guard.test-weakened` | error | `.only(`, `.skip(`, `.fixme(` or `test.skip(` anywhere under `gold/tests/**` or `gold/unit/**`. | A test was isolated or silenced and left that way. | Remove the call; if the test is wrong, repair its locator (`../../goldberry-heal/SKILL.md`) in a gold-only MR; if the app is wrong, fix the app. | Leaving it because "the suite is slow". |

The guard looks at changed files under `gold/tests` and `gold/unit` (and the other gold paths); goldberry's own runtime files (`gold/runs`, `gold/state.json`, `gold/worktrees`, `gold/auth`, `gold/loop.json`) are ignored by it.

When a guard finding appears, stop: the run is not valid until the change is split / the weakening removed.

Exit order: parked 3 > environment 2 (any check status `error`) > fail 1 > 0.

## openapi — breaking-change diff of the API spec vs base

The spec diff emits `openapi.*` ids. `diff.api.*` ids belong only to `diff.mjs` runtime captures (see `../../goldberry-diff/references/diff-anatomy.md`); the two are never mixed.

| Rule | Severity | Meaning | Fix pattern | Never like this |
|---|---|---|---|---|
| `openapi.path.removed` | error | A path present in the baseline spec is gone. | Restore the path, or deprecate before removing in a later major version. | Hiding the path from the spec. |
| `openapi.method.removed` | error | An operation on an existing path is gone. | Restore the operation. | Same. |
| `openapi.response.removed` | error | A documented response (status code) is gone. | Restore the response or document the change as intended (needs-decision). | Same. |
| `openapi.param.added-required` | error | A new required query/path/header parameter. | Make it optional with a default, or a new API version. | — |
| `openapi.param.became-required` | error | An existing parameter became required. | Keep it optional. | — |
| `openapi.param.type-changed` | error | A parameter changed type or format. | Restore the type; add a new parameter for the new shape. | Loosening to an untyped schema. |
| `openapi.param.enum-narrowed` | error | A parameter enum lost values. | Restore the values. | — |
| `openapi.request.field-removed` | error | A request body field is gone. | Restore it (clients still send it). | — |
| `openapi.request.field.became-required` | error | A request field became required. | Keep it optional or give it a default. | — |
| `openapi.request.field.type-changed` | error | A request field changed type. | Restore; add a new field and deprecate the old. | `any`/untyped. |
| `openapi.request.field.enum-narrowed` | error | A request field enum lost values. | Restore the values. | — |
| `openapi.response.field.removed` | error | A response field is gone. | Restore the field, or keep it deprecated until consumers migrate. | — |
| `openapi.response.field.type-changed` | error | A response field changed type. | Restore; add a new field and deprecate the old. | `any`/untyped. |
| `openapi.yaml-unsupported` | warn | A YAML spec cannot be parsed without the project's `yaml` package. | Human decision: add `yaml` to the project, or report openapi as not verified. | Installing a dependency into the app from the gate. |

Every `openapi.*` error is a regression unless the MR description explicitly intends it; if intended, it is a needs-decision for the human (contract update in a gold-only MR).

## trace — acceptance examples, standard rules, components

| Rule | Severity | Meaning | Typical root cause | Fix pattern | Never like this |
|---|---|---|---|---|---|
| `trace.acceptance-unautomated` | error | An acceptance example `AX-###` in `gold/ACCEPTANCE.md` names an automation path, but no test under `gold/tests` contains that AX id. | The test was not written, or the AX id comment was dropped from the test. | The missing test is a gold-only change by the standard owner (P6); the implementer may not write it. | Adding `manual:` yourself to silence the rule; deleting the example. |
| `trace.acceptance-no-automation` | warn | An acceptance example has no Automation line at all. | The example was written without saying how it is enforced. | The standard owner adds an automation path or a `manual:` line. | Guessing. |
| `trace.needs-decision` | warn | An example or rule is marked needs-decision. | Ambiguity recorded instead of guessed (P5). | A human decides; generation stays blocked until then. | Deciding on the human's behalf. |
| `trace.standard-uncompiled` | warn | A `STANDARD.md` rule is neither `Compiled` nor `Manual`. | A new rule was written without a status. | The rule's author sets the status (P5). | Guessing a status. |
| `trace.component-without-unit-test` | warn | A component listed under DESIGN.md `## Components` (legacy heading "Component Stylings" is also accepted) has no unit-test file under `gold/unit/` named after it (normalized name match). | New component without a unit test, or a renamed file. | The missing unit test is a gold-only change proposed to the standard owner. | Removing the component from DESIGN.md, or creating an empty test file. |

## a11y — axe-core over manifest pages

Prerequisite: `agent-browser` on PATH (`npm install -g agent-browser && agent-browser install`). The scripts drive the browser only through agent-browser — no Playwright, Puppeteer or Selenium inside gold/scripts.

| Rule | Severity | Meaning | Fix pattern | Never like this |
|---|---|---|---|---|
| `a11y.axe.<axeRuleId>` | critical / serious impact -> error; moderate -> warn; minor -> info | An axe rule (e.g. `a11y.axe.color-contrast`, `a11y.axe.button-name`, `a11y.axe.label`) failed on a manifest page. | Fix the markup/styles: `<label for>`, `aria-label`, token colours with enough contrast. | Adding the page to `gold/baselines/a11y-known.json` (protected, CODEOWNERS, human-only). |
| `a11y.runtime.unreachable` | error | The app did not answer on the candidate URL. | Start the app / check `ports.candidate`; rerun once. | Reporting a11y as passed. |
| `a11y.runtime.no-driver` | error (exit 2) | agent-browser missing or its browser runtime not installed. | `npm install -g agent-browser && agent-browser install` (>= 0.44.0; `GOLDBERRY_AGENT_BROWSER` or `settings.browser.binary` overrides the binary); rerun once. | `--only` without a11y, `--level quick` to hide it. |
| `a11y.no-axe` | error | No axe-core source found. | Human: `npm i -D axe-core`. Axe source order: the project's `node_modules/axe-core` -> agent-browser's own `a11y` command (axe 4.12.1) -> `a11y.no-axe`. | Reporting a11y as passed. |
| `a11y.stage-crashed` | error | The stage itself failed. | Environment problem: fix and rerun once. | Reporting a11y as passed. |

Issues already listed in `gold/baselines/a11y-known.json` do not fail; new ones do. That file is `{ "known": ["<fingerprint>"] }`: the fingerprints are copied from a run's `check.json`, and the file is protected (CODEOWNERS, human-only). If `a11y` is skipped, the reason is in `check.json` (agent-browser missing or its browser runtime not installed (`agent-browser install`), app unreachable, or level < standard).

## slop — rule-based lint over changed UI files (only `isNew` fails)

See `../../goldberry-slop/references/slop-rules.md` for the full table (meaning, regex intuition, replacement, severity, override key). Summary of severities: `slop.gradient-text`, `slop.default-gradient`, `slop.glassmorphism`, `slop.glow`, `slop.placeholder-name`, `slop.lorem-ipsum`, `slop.vague-error`, `slop.generic-heading`, `slop.emoji-in-ui` (unless `allowEmoji`), `slop.raw-color` (only with `slop.tokensFile` configured) are errors; `slop.animated-layout`, `a11y.outline-none`, `a11y.placeholder-as-label`, `slop.parse-error` are warn unless overridden; `slop.heading-skip`, `a11y.img-alt`, `a11y.icon-button-name`, `a11y.positive-tabindex` are errors. Overrides go in `settings.slop`: `slop.rules: { "slop.glow": "off" }` — only with a human decision.

## tests — project Playwright tests and unit tests

| Rule | Severity | Meaning | Fix pattern | Never like this |
|---|---|---|---|---|
| `tests.playwright-failed` | error | The project's Playwright run (`npx playwright test --config gold/playwright.config.ts`) failed. | Locator drift: `../../goldberry-heal/SKILL.md`; assertion mismatch: regression. | `.skip`, `force: true`, retries. |
| `tests.unit-failed` | error | `settings.tests.unitCommand` exited non-zero. | Fix the code or the unit test. | Unsetting `tests.unitCommand`. |
| `tests.config-missing` | error | `gold/playwright.config.ts` (or the unit command configuration) is missing. | Restore the protected file from the base ref; rerun once. | Creating a permissive config. |

Command the check runs: `npx playwright test --config gold/playwright.config.ts`.

| Situation | Root cause | Fix pattern | Never like this |
|---|---|---|---|
| Locator failure (element not found, strict mode, changed name) | Selector/text/structure changed in the app. | Repair the locator in `gold/tests/**` with `../../goldberry-heal/SKILL.md` (gold-only MR). | `force: true`, `.skip`, `retries`, broad CSS. |
| Assertion mismatch (expected value differs) | The behaviour changed. | It is a regression until a human says otherwise: report it; if intended, the human updates the test/standard in a gold-only MR. | Editing the assertion or expected snapshot in the app MR. |
| Snapshot differs on a non-frozen page | Visual change. | Route to `../../goldberry-diff/SKILL.md` review. | `--update-snapshots` in the app MR. |

## experiments — `check --experiments <flag[,flag]>`

| Rule | Severity | Meaning | Typical root cause | Fix pattern | Never like this |
|---|---|---|---|---|---|
| `exp.parity-failed` | error (1 Karat each, max 4) | a11y or tests fail in a non-control variant but pass in control. | The variant branch lacks a label, a test id, or a state the control has. | Fix the variant's markup/behaviour so it reaches control parity; add the missing a11y attribute in the variant component. | Pointing the variant at control, removing the flag, running without `--experiments`. |
| `exp.control-failed` | info | Both control and variant fail: the variant did not cause it. | Pre-existing defect. | Fix once under the control finding; list it. | Counting it twice. |
| `exp.variant-unreachable` | error (raised by the a11y stage) | The app did not serve the requested variant (`?gbxp=<flag>:<variant>`, header, env). | Flag wiring missing: param/header not read, feature-flag SDK not initialised, env not passed to `app.startCommand`. | Fix the flag wiring in app code; if the flag definition is wrong, the human edits the manifest. | Falling back to control silently. |

## phase — optional source scan (`settings.phase.enabled` or `--only phase`; joins `full` only when enabled)

| Rule | Severity | Meaning | Fix pattern | Never like this |
|---|---|---|---|---|
| `phase.<signal>` (new, critical) | error (1 Karat each, max 4) | A runtime-performance defect the scanner found in changed source: reduced motion ignored, rAF-driven setState, loop not paused off-screen. | Follow the finding's `use (fix)` hint in app code (lifecycle-aware animation, pause when hidden). | Editing `phase-baseline.json` in the app MR; disabling the check. |
| `phase.<signal>` (new, high) | warn | Same, lower severity. | Review item. | — |
| `phase.not-installed` | error with `--only phase`; skipped with reason otherwise | phase is requested or enabled but not installed. | Human decides: `npx skills add vercel-labs/phase --skill phase`. | Installing it yourself. |
| `phase.failed` | error finding (check.mjs then exits 1, not 2) | The scanner did not run (usage or environment). | Fix the invocation / environment, rerun once. | Reporting phase as passed. |

Command: `node <phase skill>/scripts/scan.mjs --json --baseline phase-baseline.json --diff <ref> <paths>`.

## Coverage block

`check.json` and `report.md` carry: `acceptance { total, automated, manual, needsDecision }`, `standard { total, compiled, manual }`, `components { total, unitTested }`, `pages { total, frozen }`, `endpoints { total }`. Always report the block and what is NOT covered: manual and needs-decision acceptance examples, manual standard rules, components without a unit test, unfrozen pages, endpoints never captured.

## bombadil — property-based exploration (full level)

Settings: `bombadil: { enabled, timeLimit: "5m", spec: "gold/properties.ts", args: [] }`. Install: `npm i -D @antithesishq/bombadil@0.8.1` (MIT; the unscoped `bombadil` package is an unrelated tool). The check runs `bombadil browser test --headless --time-limit <settings.bombadil.timeLimit> --exit-on-violation --output-path <runDir>/bombadil.bin --output-path-overwrite <url> <settings.bombadil.spec>`.

| Rule | Severity | Meaning | Fix pattern | Never like this |
|---|---|---|---|---|
| `bombadil.not-installed` | error | Enabled but the binary is missing (hint `npm i -D @antithesishq/bombadil@0.8.1`). | Human installs it; report as an error, not a skip. | Reporting bombadil as skipped. |
| `bombadil.unsupported-platform` | skipped (reason) | Windows or Intel mac: no bundled binary. | Report "skipped — unsupported platform". | Reporting it as passed. |
| `bombadil.violations` | error | bombadil exited 2: a property was violated (crash, invariant broken on generated input). Read the trace with `bombadil trace <runDir>/bombadil.bin --json`. | Fix the app code path that violates the property. | Narrowing the generator or editing `gold/properties.ts` to hide it. |
| `bombadil.failed` | error | Any other non-zero exit from bombadil. | Environment problem: fix and rerun once. | Reporting it as passed. |

## Karat rows (24K = everything passed)

| Source | Deduction | Cap |
|---|---|---|
| new slop errors | 1 each | 6 |
| a11y serious / critical | 1 each | 6 |
| openapi breaking | 2 each | 8 |
| tests failing | 4 | — |
| guard | 6 | — |
| `fixer` shortcuts (`fix.*` errors) | 1 each | 4 |
| frozen-page pixel change or broken page | 1 each | 6 |
| `exp.parity-failed` | 1 each | 4 |
| phase new critical | 1 each | 4 |
| parked findings | 2 each | 6 |
| eye and perf | never | — |

`check.json.karatBreakdown` lists what was deducted.

Every perf number is a single lab sample, labelled "lab estimate"; the Core Web Vitals thresholds (LCP <= 2.5 s, CLS <= 0.1, FCP <= 1.8 s, TTFB <= 800 ms) are field metrics at the 75th percentile. INP (<= 200 ms) needs real interaction and is not measured by the perf stage.
