# Scripts reference

Every script, flag, exit code, artifact and setting of goldberry. The scripts are plain Node ESM with no dependencies; the `goldberry-standard` skill copies them from `skills/goldberry-loop/scripts/` into a project as `gold/scripts/`. Run them as `node gold/scripts/<name>.mjs`. If this page and a script disagree, that is a bug: fix both.

Every script run on its own prints `run <id> -> gold/runs/<id>` as its first line and writes its artifacts there; inside a frame only `frame.mjs` prints it and the stage scripts stay silent. `doctor.mjs` is the exception: it has no run and writes nothing, and its last line is `doctor: <n> check(s), <m> failing`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | pass |
| 1 | deterministic findings failed (veto) |
| 2 | usage, manifest or environment error |
| 3 | parked: attempt cap reached; human required |

## Levels

| Level | Checks |
|---|---|
| `quick` | slop, openapi, trace, guard, fixer |
| `standard` (default) | quick + a11y, tests |
| `full` | standard + bombadil (+ phase when `settings.phase.enabled`) |

## Scripts

### `frame.mjs`

```
node gold/scripts/frame.mjs [--base REF] [--level quick|standard|full] [--experiments <flags|all>] [--eye] [--skip check,diff,eye,report] [--reset] [--out PATH]
```

Runs the full frame in one run directory: `check -> diff -> (eye) -> report`, updates `gold/loop.json` and ends with:

```
VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<runDir>
```

| Flag | Effect |
|---|---|
| `--base REF` | Passed to `check` and `diff`. |
| `--level` | Passed to `check`. |
| `--experiments` | Passed to `check` and `diff`; `all` = every flag in the manifest. |
| `--eye` | Run `eye` between `diff` and `report`. |
| `--skip` | Comma-separated steps to leave out. |
| `--reset` | Reopen a parked loop (human only). |
| `--out PATH` | Copy the report to PATH. |

Output, on stdout:

```
[goldberry loop <loopId> frame <n>/<max>. To finish: VERDICT: PASS from the script, never self-declared.]
loop <loopId> frame <n>/<maxFrames> state=<state>
run <runId> -> gold/runs/<runId>
stage <name>: <exit> (<summary>)
VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<runDir>
```

`--dry-run` prints the stage commands and `VERDICT: DRY-RUN karat=na …`. `eye.mjs --dry-run` and `report.mjs --dry-run` validate one run and print their plan with exit 0. The exit code is the frame's: 0 PASS, 1 FIX, 2 ENV-ERROR, 3 PARKED. A stage that exits 1 without writing its artifact is an environment error (exit 2). A frame that ends in `VERDICT: ENV-ERROR` also runs `doctor.mjs` with the same `--base` and `--eye` and prints its lines on stderr after the stage lines and before the `loop ...` line; they never change the verdict. See [loop.md](loop.md).

### `doctor.mjs`

```
node gold/scripts/doctor.mjs [--base REF] [--eye] [--dry-run]
```

One read-only answer to "is this project worth driving?", to run first whenever a run looks wrong (an ENV-ERROR frame runs it for you). No run dir, no artifact, nothing installed. One line per check on stderr, `<ok|FAIL> <check>: <detail>`, and a `fix: <what a human does>` line after every FAIL: `node` (>= 20), `driver` (settings.browser.binary, else $GOLDBERRY_AGENT_BROWSER, else agent-browser on PATH answers --version), `manifest` (parses, lists a page), `app` (with app.startCommand set: the app port is free, since goldberry starts the app itself and never tests a server it did not start, naming the process that holds a busy port; with it null: answers at app.baseUrl + app.readyPath, any status), `ready` (only while the app answers: the page shows app.ready.text or matches app.ready.selector in the forms #id, .class, tag), `auth` (every roles[].storageState exists, younger than settings.auth.maxAgeDays when set), `base` (--base REF resolves to a commit; else main or origin/main exists, master alone fails), `vision` (only with --eye: the primary provider's binary exists). The last line (stdout) is `doctor: <n> check(s), <m> failing`; exit 0 when every check passes, 2 otherwise. `--dry-run` lists the checks and probes nothing.

### `check.mjs`

```
node gold/scripts/check.mjs [--base REF] [--level quick|standard|full] [--only slop,openapi,trace,guard,fixer,a11y,tests,bombadil] [--experiments <flags|all>] [--fail-on error|warn] [--reset-attempts]
```

| Flag | Effect |
|---|---|
| `--base REF` | Git ref the change is measured against (used by `guard` and `trace`). |
| `--level` | Which checks run (default `standard`). |
| `--only` | Run just these checks. |
| `--experiments` | Re-run `a11y` + `tests` for each variant of the listed flags, or `all`. Fails with `exp.parity-failed`. |
| `--fail-on` | Lowest severity that fails the run (default `error`). |
| `--reset-attempts` | Clear the attempt counters (after a human decides). |

With `settings.app.startCommand` set, `check.mjs` always starts the candidate app with it on `ports.candidate` and stops it when the check ends: a project does not need a running server, and a port another process already holds is an environment error (exit 2) naming the port and, when the platform's tools say so, the process holding it. goldberry never tests a server it did not start. With `app.startCommand` null, the server answering at `settings.app.baseUrl` is tested as it runs.

Every script accepts `--help` (usage with examples) and `--dry-run`; an unknown option fails with the correct invocation. Summary lines:

| Script | Last line |
|---|---|
| `check.mjs` | `check: <runId> karat=<k> errors=<n> warns=<n> parked=<n>` |
| `diff.mjs` | `diff: <runId> pages=<n> changed=<n> broken=<n> errors=<n> warns=<n> parked=<n>` |
| `eye.mjs` | `eye: <runId> regions=<reviewed> findings=<n> unreviewed=<n> inconclusive=<n>[ confirmed=<n>][ deltas=<d>]` |
| `report.mjs` | `report: <runId> karat=<k> errors=<n> warns=<n> parked=<n>` |

`a11y.mjs` is a stage run by `check.mjs`, not user-facing; its summary line is `a11y: <runId> pages=<n> violations=<n> errors=<n> warns=<n> unreachable=<n>`. Flags: `--base`, `--experiments`, `--roles <ids>` (visitors to audit as: role ids and `anonymous`), `--load-timeout-ms`, `--dry-run`. A page with `roles` is audited only as those roles; a page without `roles` signed out and as every role with a state file. Env errors are not findings: a page that does not load after 3 attempts (`navigation`), a visit that ends on the login page (`login-redirect`: "redirected to login") and a listed role without its state file (`no-auth-state`) are listed in `envErrors` of `a11y-result.json` and of the a11y entry of `check.json`; the audit goes on with the next visit and the stage exits 2 (exit 1 only when every visit was audited and a violation fails). The stage stops as `a11y.runtime.unreachable` only when its first 3 visits all find the app down and nothing has loaded.

Writes `check.json` with `checks[]`, `findings[]`, `attempts[]` and `experiments[]`.

Checks: `slop` (rule ids under `slop.*`), `openapi` (breaking changes), `trace` (`trace.acceptance-unautomated`, `trace.acceptance-no-automation`, `trace.standard-uncompiled`, `trace.needs-decision`, `trace.component-without-unit-test`, `trace.override-without-reason`, `trace.acceptance-dependency-cycle`, `trace.assumption-unchecked`), `guard` (P3: `guard.gold-and-app-mixed`, `guard.test-weakened`; warn: `diff.devex-config-touched`), `fixer` (judges only the added (`+`) lines of the change set against `--base`: `fix.symptom-pattern` (error: a catch that is empty or only logs, `as any`, `@ts-ignore`, `eslint-disable` without a description, `.skip(`, `.fixme(`, `.only(`, `--update-snapshots`, `waitForTimeout(` in a test, `setTimeout(` or `sleep(` in a browser-runner test), `fix.defensive-fallback`, `fix.narrative-comment`, `fix.deep-nesting` (warn). Without `--base` it is skipped with a reason.), `a11y` (axe-core injected into the page through agent-browser `eval`; serious and critical), `tests` (the project's own Playwright runner on `gold/tests/`, plus `tests.unitCommand`; a failure is `tests.unit-failed`), `bombadil` (property-based), `phase` (optional: vercel-labs/phase, a deterministic runtime-performance source scan; `node <phase skill>/scripts/scan.mjs --json --baseline phase-baseline.json --diff <ref> <paths>`, only new `critical` findings count; findings `phase.<signal>`; `phase.not-installed` carries the hint `npx skills add vercel-labs/phase --skill phase`; `phase.failed` when the scan crashes). Enable with `settings.phase.enabled` or `--only phase`.

### `diff.mjs`

```
node gold/scripts/diff.mjs [--base REF] [--run-id ID] [--only pages,api] [--pages a,b] [--baseline DIR] [--save-baseline] [--url URL] [--from-run ID] [--experiments <flags|all>] [--noise-mask] [--load-timeout-ms MS]
```

| Flag | Effect |
|---|---|
| `--base REF` | Git ref to build the baseline from. |
| `--run-id ID` | Put output in `gold/runs/<ID>/`. |
| `--only` | `pages`, `api` or both. |
| `--pages a,b` | Only these page ids from `gold/manifest.json`. |
| `--baseline DIR` | Use a saved baseline directory instead of building one. |
| `--save-baseline` | Write the baseline capture (remote mode: this run's candidate capture) to `gold/baselines/<ref>/`. |
| `--url URL` | Remote mode: capture the site at `URL` as the candidate. Nothing is started, built or checked out. Needs `--baseline DIR`, or `--save-baseline` to record the first baseline. `settings.app.startCommand` null is remote mode at `app.baseUrl`. |
| `--roles a,b` | Visitors to capture as (role ids and `anonymous`). A page with `roles` is captured only as those roles; a page without `roles` signed out and as every role with a state file. |
| `--from-run ID` | With `--save-baseline`: save the candidate capture of the finished run `gold/runs/<ID>/` (`pages/`, `api/`, `capture*.json`) as `gold/baselines/<ref>/`. Captures nothing. |
| `--experiments` | Diff every variant of the listed flags, or `all`; visual deltas become `exp.delta` review items. |

Writes `diff.json` with `pages[]`, `api[]`, `experiments[]` and `perf[]`. Rule ids: see the [complete list](#rule-ids). `--noise-mask` captures the baseline twice and ignores regions that differ between the two captures (not in remote mode). A page `mask` in `gold/manifest.json` (CSS selectors or `{ x, y, width, height }` regions) is measured on each capture and its pixels are not compared (`maskRegions` in `diff.json`). Pages that could not be captured are env errors in `envErrors` of `diff.json`, not findings: a role without its state file (`no-auth-state`) and a capture that ends on the login page (`login-redirect`, status `login-redirect`, no screenshot, not compared). The diff then exits 2.

**Performance** (control pass only, never deducts Karat). After a page settles, one eval reads TTFB, FCP, LCP and CLS from the Performance API. Both builds are measured alike: each app is started right before its capture, each capture uses a fresh browser per role, the pages come in the same order and neither side gets a warm-up load. `perf.<metric>-budget` (warn) fires over `settings.perf`. `perf.<metric>-regressed` (warn) needs two things: candidate > baseline x `regressionRatio`, and an absolute delta of more than 100 ms for LCP, FCP and TTFB (0.05 for CLS), because two loads of one build on a quiet machine differ by tens of milliseconds. `perf.cls-interactive-moved` (warn) is a layout shift that moved a control by at least 8 px or with a value of at least 0.01.

**Worst-case check** (`settings.diff.worstCase`, default `false`). On, every candidate page of the light theme is, right after its normal capture and in the same browser page, given long content: every short text node becomes its own words repeated (`Invoices` -> `Invoices Invoices Invoices`), every `table tbody` and `ul`/`ol` with 1 to 11 rows gets clones of its last row until 12. The injected page is measured (`pages[].worst = { injectedTexts, clonedRows, overflowPx, widest, clipped }`), photographed as `<viewport>-<theme>[-state][.role].worst.png` and judged by two warnings that never deduct Karat: `diff.page.worst-overflow` (the page scrolls sideways; names the element that makes it scroll: the one whose box or text reaches furthest past the viewport among those no ancestor clips or scrolls on the x axis) and `diff.page.worst-clipped` (up to 10 elements whose box cuts their text off and unreachable: `overflow: hidden` or `clip` on that axis, with the selector and the first 40 characters of the text; scroll regions (`overflow: auto` or `scroll`) are not flagged). The text is synthetic: it shows where a layout breaks under long labels and a dozen rows, it does not replace real data. With the setting off nothing extra is captured and the artifacts are the same as before.

### `eye.mjs`

```
node gold/scripts/eye.mjs [--run ID] [--regions N] [--consensus] [--provider pi|claude] [--dry-run]
```

| Flag | Effect |
|---|---|
| `--run ID` | Review the changed regions of that run (default: latest). |
| `--regions N` | Review at most N regions of the run, most important first (default `settings.vision.maxRegions`, 20); the rest count as unreviewed. |
| `--dry-run` | Check the run, its diff.json and the provider and print what would be reviewed; exit 0, or 2 naming what is missing. |
| `--consensus` | Run a second provider; items both flag are findings, items one flags are review. |
| `--provider` | `pi` (GLM vision, default) or `claude`. |

Writes `eye.json`. Eye items are review-only and never deduct Karat. See [vision.md](vision.md).

### `report.mjs`

```
node gold/scripts/report.mjs [--run ID] [--format md|json|all] [--out PATH] [--dry-run]
```

Closes the run: writes `report.json`, `report.md` (with the Karat score and the Coverage table) and `triage-input.md`. `--out PATH` also writes the report there. The Summary eye row, Needs review and NOT verified state `N of M regions reviewed` from eye.json (`report.json` -> `eye`). `--dry-run` prints what would be written and exits 0 without writing or closing; a missing run or check.json is exit 2.

## Rule ids

On exit 2 run `node gold/scripts/doctor.mjs`: exit 0 is ok, exit 2 names the failing item and its fix (a busy app port is named with the process that holds it: stop it, or set `app.startCommand` to null to test a server you start yourself). The standard skill runs it, then one `frame.mjs --level quick --base <ref>`, to prove the scaffold; the loop runs it first in `env-error`.

The scripts' `--help` is the source of truth; the human-readable version is [check-rules.md](../skills/goldberry-check/references/check-rules.md).

| Prefix | Rule ids |
|---|---|
| `slop.` | one id per rule in [slop-rules.md](../skills/goldberry-slop/references/slop-rules.md), plus `parse-error` for a file that cannot be parsed |
| `a11y.` | `axe.<rule>` (for example `axe.button-name`, `axe.color-contrast`, `axe.label`), `icon-button-name`, `img-alt`, `outline-none`, `placeholder-as-label`, `positive-tabindex`, `no-axe`, `runtime.no-driver`, `runtime.unreachable`, `stage-crashed` |
| `openapi.` | `path.removed`, `method.removed`, `param.removed`, `param.type-changed`, `param.became-required`, `param.added-required`, `param.enum-narrowed`, `request.field-removed`, `request.field.type-changed`, `request.field.became-required`, `request.field.enum-narrowed`, `response.field.removed`, `response.field.type-changed`, `response.field.enum-changed`, `response.removed`, `response.removed-non-2xx`, and the informational `path.added`, `method.added`, `param.added-optional`, `param.enum-extended`, `request.field.added`, `response.added`, `response.field.added`, `description.changed`, `ref-external` |
| `trace.` | `acceptance-unautomated`, `acceptance-no-automation`, `component-without-unit-test`, `standard-uncompiled`, `needs-decision`, `override-without-reason`, `acceptance-dependency-cycle`, `assumption-unchecked` |
| `guard.` | `gold-and-app-mixed`, `test-weakened` |
| `fix.` | `symptom-pattern`, `defensive-fallback`, `narrative-comment`, `deep-nesting` |
| `tests.` | `playwright-failed`, `unit-failed`, `config-missing` |
| `bombadil.` | `violations`, `failed`, `not-installed`, `unsupported-platform` |
| `phase.` | `<signal>`, `not-installed`, `failed` |
| `diff.page.` | `frozen-changed`, `regressed`, `visual-changed`, `pixel-changed`, `pixel-diff`, `changed`, `broken`, `horizontal-overflow`, `clipped-content`, `dimension-change`, `worst-overflow`, `worst-clipped` |
| `diff.aria.` | `name-loss`, `structure-changed` |
| `diff.api.` | `field-removed`, `field-added`, `type-changed`, `value-changed`, `error-introduced`, `status-5xx`, `status-changed`, `unreachable`, `write-skipped` |
| `diff.` | `no-baseline`, `devex-config-touched` |
| `diff.` | `devex-config-touched` |
| `exp.` | `parity-failed`, `control-failed`, `variant-unreachable`, `delta` (review) |
| `perf.` | `<metric>-budget`, `<metric>-regressed`, `cls-interactive-moved` (warn-only) |
`diff.page.horizontal-overflow` (the document scrolls sideways) and `diff.page.clipped-content` (an element runs past the viewport edge while the document does not scroll, because an ancestor hides its overflow-x) name the element that forces the width: its selector, its text and how far its rect runs past the edge. Both are errors when new and warnings when the baseline had them. `diff.page.worst-overflow` and `diff.page.worst-clipped` (warn, only with `settings.diff.worstCase`) judge the candidate page with injected long text and 12-row lists: the document scrolls sideways, or an element cuts its text off and unreachable (`overflow: hidden` or `clip`); scroll regions are not flagged.

Known accessibility issues are fingerprints in `gold/baselines/a11y-known.json`: a matching fingerprint is reported as known, a new one as a finding.

## Artifacts

One directory per run, `gold/runs/<id>/`:

| File | Written by | Contents |
|---|---|---|
| `check.json` | `check` | per check: status, summary, findings; `attempts[]`, `experiments[]` |
| `diff.json` | `diff` | `pages[]`, `api[]`, `experiments[]`, `perf[]` |
| `eye.json` | `eye` | review items with crop paths, never a pass |
| `report.json`, `report.md` | `report` | Karat score, findings by category, Coverage table |
| `triage-input.md` | `report` | the input for the one MR comment |
| `a11y-result.json` | `a11y` (a stage of `check`) | the axe audit: visits, violations, fingerprints |
| `capture.json`, `pages/`, `api/`, `crops/`, `baseline/` | `diff` | screenshots, ARIA snapshots and JSON of baseline and candidate, annotated crops of every changed region |
| `pipeline.json` | `report` | the stage order with exit codes and timings |

`GOLDBERRY_RUN_ID` pins the run directory; `report.mjs` closes it. `GOLDBERRY_VARIANT` applies an experiment variant. `GOLDBERRY_AGENT_BROWSER` overrides the agent-browser binary. The driver must be agent-browser >= 0.44.0 (npm launcher: Node >= 22). A missing or older driver raises `a11y.runtime.no-driver` with exit 2 and the install hint (`npm install -g agent-browser && agent-browser install`). See [agent-browser.md](agent-browser.md).

## Settings: `gold/manifest.json`

Settings live under `"settings"` in the manifest. The full annotated file is in [`skills/goldberry-standard/templates/gold/`](../skills/goldberry-standard/templates/gold/).

| Key | Meaning |
|---|---|
| `app.baseUrl`, `app.startCommand`, `app.installCommand`, `app.readyPath`, `app.readyTimeoutMs` | How to start and reach the app. With `app.startCommand` set goldberry always starts the app itself (`{port}` becomes `ports.candidate`, or the port `app.baseUrl` names) and refuses a port another process holds; `null` means the server you start yourself at `app.baseUrl` is tested. |
| `app.loadTimeoutMs` | Page-load timeout of `diff.mjs` and `a11y.mjs` (default 60000 ms); `$GOLDBERRY_LOAD_TIMEOUT_MS` and then `--load-timeout-ms` override it. Sent to agent-browser as `AGENT_BROWSER_DEFAULT_TIMEOUT`. |
| `app.loginPath` | Path of the sign-in page (default `null`: a final path segment `login`, `log-in`, `signin` or `sign-in`). A visit that ends there is "redirected to login" in `a11y.mjs`. |
| `app.ready.text`, `app.ready.selector` | Optional: after app.readyPath answers, the served HTML must contain the text and match the selector (#id, .class or tag) within app.readyTimeoutMs, else the diff stops with an environment error naming what never showed. Without them an HTTP answer is enough. |
| `capture.breakpoints` | Widths whose both sides diff also captures: each width b adds viewports b-1 and b (bp-<width>), as tall as the configured viewport nearest in width. Default []. |
| `baseline.ref`, `baseline.worktreeDir` | The git ref the baseline is built from and where its worktree lives. |
| `browser.binary` | The agent-browser binary (default `agent-browser`). `GOLDBERRY_AGENT_BROWSER` overrides it. |
| `capture.viewports`, `capture.themes`, `capture.pixelThreshold`, `capture.minRegionArea` | What `diff` captures and how much change counts. |
| `capture.ignore.apiFields`, `capture.ignore.pagePaths` | Noise filtering for the API and page diff. |
| `safeHosts` | The only hosts non-GET requests may be sent to. |
| `protected` | The gold files `guard` protects. |
| `attempts.max` | Failed fix attempts per finding before parking (default 2). Loop `maxFrames` = `attempts.max + 1`. |
| `diff.worstCase` | `false` by default. `true`: `diff` also judges every candidate page with injected long text and 12-row lists (`diff.page.worst-overflow`, `diff.page.worst-clipped`, `*.worst.png`). Must be `true` or `false`. |
| `tests.playwrightCommand`, `tests.unitCommand` | The project's own runners for `gold/tests/` and `gold/unit/`; `null` disables one; a unit failure is `tests.unit-failed`. |
| `perf` | Budgets: `lcp: 2500`, `cls: 0.1`, `ttfb: 800`, `fcp: 1800`, `regressionRatio: 1.25`. A regression also needs more than 100 ms (0.05 for CLS), see the `diff.mjs` section. |
| `vision.primary.*`, `vision.second`, `vision.consensus` | The `eye` providers. A gold-file change: propose it, a human applies it. |
| `slop.include`, `slop.exclude`, `slop.tokensFile`, `slop.allowEmoji` | What the slop gate scans and allows. |
| `slop.includeWithElementCalls` | Script files (default `**/*.ts`, `**/*.mts`, `**/*.js`, `**/*.mjs`) linted only when they render markup with a React-style `createElement(type, props)` call; `document.createElement` does not count, so non-UI scripts are never linted. `[]` turns it off. |
| `openapi.candidate`, `openapi.baseline` | The OpenAPI documents compared. |
| `bombadil.enabled`, `bombadil.args` | The property-based check. |
| `phase.enabled`, `phase.skillDir`, `phase.baseline`, `phase.paths` | The optional phase scan: where the skill is, the committed baseline, which paths to scan. |
| `bombadil.enabled`, `bombadil.timeLimit`, `bombadil.spec`, `bombadil.args` | The property-based check. |

The rest of the manifest (pages, endpoints, roles, experiments, viewports) is documented in [the manifest reference](../skills/goldberry-discover/references/manifest.md).

## Experiment manifest

```json
"experiments": [
  { "flag": "checkout-cta", "variants": ["A", "B", "C"], "param": "gbxp", "header": "X-Experiment" }
]
```

`"A"` is the control. A variant is applied with `?gbxp=<flag>:<variant>`, the optional header and `GOLDBERRY_VARIANT`.
