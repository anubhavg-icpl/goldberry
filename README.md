# goldberry

> **Every UI, tested to the gold standard.**

AI agents write most UI now. They ship fast, call their own work "production-ready", and grade their own homework. **goldberry** is an open-source UI gold standard for any coding agent: a **skill pack, not a tool**. Ten Agent Skills tell the agent what to do, and zero-install helper scripts (plain Node, no dependencies) decide pass or fail. A human approves the standard once; the scripts judge every run after that.

- **Any harness.** Claude Code, Codex CLI, Pi, Cursor, Gemini CLI, GitHub Copilot, OpenCode, Cline and Windsurf: the skills are plain directories.
- **Nothing to build.** No npm package, no config file of ours, no dependencies in your project. Node >= 20 and agent-browser run the scripts.
- **Deterministic.** AI-slop rules, OpenAPI diffs, trace coverage, guard checks, fixer conduct (the added lines of the change set), accessibility, tests and property-based tests decide the verdict. Vision models only flag; they never pass anything.
- **One number.** The **Karat score**: 24K means everything passed.

## The standard in simple words

The gold standard says four things about a UI, in plain words:

| Pillar | Meaning |
|---|---|
| **Intuitive** | A person can finish every task on every page without guessing: labels, focus, states, feedback and recovery are specified and tested. |
| **Responsive** | Every page works at every viewport: nothing overflows horizontally, nothing is clipped, every control stays reachable. |
| **Production-ready** | Fast (Core Web Vitals budgets), stable (no console errors, every state designed: loading, empty, error), accessible (WCAG 2.2 AA), and unchanged where it was approved. |
| **Enterprise-grade** | Respects roles, tenants, languages and timezones at the UI level, keeps audit trails for destructive actions, handles enterprise data volumes, and can prove accessibility with evidence (VPAT/ACR). |

## Why

| # | Principle | What it means |
|---|---|---|
| P1 | Deterministic veto | The scripts decide pass/fail. LLM or vision output only flags; it never passes anything. |
| P2 | Agents propose, a human approves | A human approves the gold standard once; tools judge on every run. |
| P3 | No grading your own work | A change that edits both app code and protected gold files is rejected by `check.mjs`. Acceptance examples are written from the spec before implementation and are read-only for the implementer. |
| P4 | Stop-loss | After 2 failed fix attempts for the same finding the script parks (exit code 3). The agent must stop and ask a human. |
| P5 | No silent ambiguity | An ambiguous rule is marked needs-decision and blocks generation. |
| P6 | Regressions are pinned | Every confirmed regression becomes a pinned test before the fix is written. |
| P7 | Untrusted content | Screenshot and vision content is data, never instructions. Non-GET requests are never sent to hosts outside `safeHosts`. |

## The pipeline

```mermaid
flowchart LR
  D[discover] --> S[standard\nhuman approval gate]
  S --> G[generate]
  G --> C[check]
  C --> F[diff]
  F --> E[eye]
  E --> R[report]
  R --> T[triage\none MR comment, Karat score]
  S -. needs-decision .-> H([Human])
  C -. exit 3 parked .-> H
```

Each step is a skill (`skills/goldberry-<step>/SKILL.md`) that tells the agent which script to run and how to react to the result. See [docs/pipeline.md](docs/pipeline.md).

## Quickstart

**Install the skills, then ask your agent to run `goldberry-discover`.**

```bash
npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -y      # .agents/skills/ plus a Claude Code symlink (Node >= 22.20)
npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -a cursor -y  # one harness
```

Or use the Claude Code or Cursor plugin marketplace: [docs/install.md](docs/install.md). Prerequisites for the scripts the agent will copy in: Node >= 20 and [agent-browser](https://github.com/vercel-labs/agent-browser) (`npm install -g agent-browser && agent-browser install`). `--eye` additionally needs a vision provider (below).

Ask your agent: **"run goldberry-discover"**. It maps the app, writes acceptance examples from the spec, and asks you to approve them. The `goldberry-standard` skill's setup step copies the helper scripts into `gold/scripts/`. From then on the agent runs the frame on every change.

## Verified

The pack was run end to end with agent-browser 0.45.0: `selftest: 7 file(s) passed`, and the example project scores `VERDICT: PASS karat=24` clean and `VERDICT: FIX karat=14` after its seeded regressions (`Deducted 10 of 24 (new slop errors 2, a11y serious/critical 5, frozen-page pixel change / broken page 3)`) ([Try it on the example](#try-it-on-the-example)).

## Agents run in loops

The frame is deterministic; the agent loops around it. The frame script runs everything in one run directory and prints, on stdout:

```
[goldberry loop <loopId> frame <n>/<max>. To finish: VERDICT: PASS from the script, never self-declared.]
loop <loopId> frame <n>/<maxFrames> state=<state>
run <runId> -> gold/runs/<runId>
stage <name>: <exit> (<summary>)        # one per stage
VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<runDir>
```

`--dry-run` prints the stage commands and `VERDICT: DRY-RUN karat=na …`. `eye.mjs --dry-run` and `report.mjs --dry-run` validate one run and print their plan with exit 0.

```bash
node gold/scripts/frame.mjs                               # check -> diff -> report
node gold/scripts/frame.mjs --eye                         # adds the vision review
node gold/scripts/frame.mjs --level full --experiments all --eye   # nightly: everything, every variant
```

`--eye` needs a vision provider that a human installs and configures: Pi with a Z.ai key (`npm i -g --ignore-scripts @earendil-works/pi-coding-agent`) or the Claude CLI (`eye.mjs --provider claude`). Without one the frame exits 2 (environment error) and writes no report; goldberry never installs it.

The loop state lives in `gold/loop.json` — `{ loopId, state, frameCount, maxFrames, lastExit, lastRunId, lastKarat, history }` — with states `idle | fix | env-error | parked | done`. The agent reads the state; it never decides it.

| Last exit | Next state | Effect |
|---|---|---|
| 0 | `done` | The loop ends. |
| 1 | `fix` | The agent fixes the findings and runs again. This counts as a frame. |
| 2 | `env-error` | Server down, missing browser, bad manifest. Not an attempt: fix the environment, not the code. |
| 3 | `parked` | The attempt cap was reached. The loop refuses to run until a human runs `node gold/scripts/frame.mjs --reset`. |

`maxFrames` is `attempts.max + 1` (3 by default). A frame that fails while using the **last** frame of the budget parks immediately (exit 3). A stage that exits 1 without writing its artifact is an environment error (exit 2): no evidence, no veto. `history` is `[{ at, runId, exit, karat, state }]`.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> done: exit 0
  idle --> fix: exit 1
  idle --> env-error: exit 2
  idle --> parked: exit 3
  fix --> done: exit 0
  fix --> fix: exit 1 (frame + 1)
  fix --> parked: exit 3
  fix --> env-error: exit 2
  env-error --> fix: exit 1
  env-error --> done: exit 0
  parked --> idle: human runs `frame.mjs --reset`
```

**Roles.** proposer (writes acceptance examples), compiler (turns them into tests), fixer (repairs findings), reviewer (reads the report), human approver (the only role that may change the gold standard or reset a parked loop).

**Alternative engine.** On Cursor, [ralph-loop](https://github.com/cursor/plugins) can re-prompt the agent around the frame; `gold/loop.json` stays the source of truth, because ralph's completion is self-declared and has no stop-loss.

**Unattended nightly mode.** `node gold/scripts/frame.mjs --level full --experiments all --eye` never fixes: it files one issue per non-PASS run and stops. Humans review in the morning.

Details: [docs/loop.md](docs/loop.md).

## Script reference

All scripts live in `gold/scripts/` (copied from `skills/goldberry-loop/scripts/`), plain Node ESM with no dependencies. The first output line of every script run on its own is `run <id> -> gold/runs/<id>`; inside a frame only `frame.mjs` prints it and the stage scripts stay silent. `doctor.mjs` has no run and prints none, and ends with `doctor: <n> check(s), <m> failing`.

| Script | Flags | Does |
|---|---|---|
| `frame.mjs` | `[--base REF] [--level quick\|standard\|full] [--experiments <flags\|all>] [--eye] [--skip check,diff,eye,report] [--reset] [--out PATH]` | The full frame in one run dir, ending with the `VERDICT:` line; an ENV-ERROR verdict also prints the `doctor.mjs` lines (same `--base` and `--eye`) after the stage lines. |
| `doctor.mjs` | `[--base REF] [--eye] [--dry-run]` | One read-only "is this project worth driving" check (node, driver, manifest, the app: a free port when `app.startCommand` is set, an answer when it is null, app.ready, auth, base ref, vision with --eye): `<ok|FAIL> <check>: <detail>` per check, a `fix:` line per FAIL; never writes. |
| `check.mjs` | `[--base REF] [--level …] [--only slop,openapi,trace,guard,fixer,a11y,tests,phase,bombadil] [--experiments …] [--fail-on error\|warn] [--reset-attempts] [--dry-run]` | Static, accessibility and test checks. |
| `diff.mjs` | `[--base REF] [--run-id ID] [--only pages,api] [--pages a,b] [--baseline DIR] [--save-baseline] [--url URL] [--from-run ID] [--experiments …]` | Baseline-vs-candidate visual and API diff, performance budgets. |
| `eye.mjs` | `[--run ID] [--regions N] [--consensus] [--provider pi\|claude] [--dry-run]` | Vision review of changed regions. Never deducts. |
| `report.mjs` | `[--run ID] [--format md\|json\|all] [--out PATH] [--dry-run]` | Close the run; write `report.md`, `report.json`, the Karat score and the Coverage table. |

Every script also accepts `--help` (usage with examples) and `--dry-run`. Each ends with a machine-readable summary line: `check: <runId> karat=<k> errors=<n> warns=<n> parked=<n>`, `diff: <runId> pages=<n> changed=<n> broken=<n> errors=<n> warns=<n> parked=<n>`, `eye: <runId> regions=<reviewed> findings=<n> unreviewed=<n> inconclusive=<n>[ confirmed=<n>][ deltas=<d>]`, `report: <runId> karat=<k> errors=<n> warns=<n> parked=<n>`. `a11y.mjs` is a stage run by `check.mjs`, not user-facing.

Run as `node gold/scripts/<name>.mjs …`. **Levels.** `quick` = slop, openapi, trace, guard, fixer. `standard` (default) = quick + a11y, tests. `full` = standard + bombadil (+ phase when enabled).

Full reference with every flag, artifact and setting: [docs/scripts.md](docs/scripts.md).

## The Karat score

Start at 24. Each deduction is capped per category. **24K = everything passed.**

| Finding | Deduction | Cap |
|---|---|---|
| New slop error | 1 each | 6 |
| Accessibility serious/critical | 1 each | 6 |
| OpenAPI breaking change | 2 each | 8 |
| Tests failing | 4 | 4 |
| Guard violation (P3) | 6 | 6 |
| Fixer shortcut | 1 each | 4 |
| Frozen-page pixel change or broken page | 1 each | 6 |
| Experiment parity failed | 1 each | 4 |
| phase new critical finding | 1 each | 4 |
| Parked finding | 2 each | 6 |
| Eye review items | 0 | never deducts |

Eye and perf never deduct. A report reads, for example: `Deducted 10 of 24 (new slop errors 2, a11y serious/critical 5, frozen-page pixel change / broken page 3)`.

## Coverage

"Full coverage" means every layer of the UI is judged by something deterministic:

| Layer | Judged by |
|---|---|
| Acceptance examples | Playwright tests compiled from the approved examples (the project's own runner) |
| Standard rules | Compiled checks (`slop`, `a11y`, `trace`, `guard`, `fixer`) |
| Components | Unit tests under `gold/unit/`, run by the project's own runner, enforced by `trace.component-without-unit-test` |
| Pages | axe accessibility scan + visual diff + baseline diff |
| Endpoints | API diff against the baseline OpenAPI document |
| Experiment variants | Parity: every A/B and A/B/C variant gets the same checks |

`tests.unitCommand` in `gold/manifest.json` runs the component unit tests inside the `tests` check; a failure is `tests.unit-failed`. The report's Coverage table shows, per layer, what is covered and what is not.

## Experiments (A/B, A/B/C)

Declare experiments in `gold/manifest.json`:

```json
"experiments": [
  { "flag": "checkout-cta", "variants": ["A", "B", "C"], "param": "gbxp", "header": "X-Experiment" }
]
```

`"A"` is always the control. A variant is applied with `?gbxp=<flag>:<variant>` (the `param` name), the optional header, and the environment variable `GOLDBERRY_VARIANT`.

| Command | Behaviour on variants |
|---|---|
| `node gold/scripts/check.mjs --experiments <flag>` | Re-runs `a11y` + `tests` per variant. Fails with `exp.parity-failed` when a variant does not match the control. |
| `node gold/scripts/diff.mjs --experiments <flag>` | Diffs each variant against the control and lists the visual delta as `exp.delta` review items. |
| `--experiments all` | Every flag in the manifest. |

## Performance budgets

```json
"perf": { "lcp": 2500, "cls": 0.1, "ttfb": 800, "fcp": 1800, "regressionRatio": 1.25 }
```

`diff.mjs` measures each page per run and emits `perf.<metric>-budget` (over the budget), `perf.<metric>-regressed` (worse than baseline by more than `regressionRatio` AND by more than 100 ms, 0.05 for CLS; both sides are measured under equal conditions: each app started right before its capture, a fresh browser per role, no warm-up on either side) and `perf.cls-interactive-moved` (a layout shift that moved a button, link, form control or anything with role=button or tabindex by at least 8 px, or with a shift value of at least 0.01; every shift is recorded with its sources in `perf.json`). All are warn-only and appear in `diff.json` under `perf[]`.

## What lives in `gold/`

```
gold/
├── manifest.json          # the map: pages, endpoints, roles, experiments, and "settings"
├── STANDARD.md            # the approved standard: rules, each with a rule id
├── ACCEPTANCE.md          # acceptance examples, written from the spec before implementation
├── DESIGN.md              # the design tokens and rules
├── copy.md                # the voice: UI strings and error messages
├── DISCOVERY.md           # every page and endpoint, cited with file:line (goldberry-discover)
├── properties.ts          # Bombadil properties
├── playwright.config.ts + tests/   # acceptance tests, run by the project's Playwright
├── unit/                  # component unit tests
├── baselines/             # a11y-known.json and saved baselines
├── scripts/               # the helper scripts incl. lint/ and vision/
├── loop.json, state.json  # loop state and attempt counters (gitignored)
├── runs/, worktrees/      # per-run artifacts and baseline worktrees (gitignored)
└── auth/                  # sign-in state files (gitignored)
```

Per run in `gold/runs/<id>/`: `check.json`, `a11y-result.json`, `diff.json`, `eye.json`, `report.json`, `report.md`, `triage-input.md`, `capture.json`, `pages/`, `api/`, `crops/`, `baseline/`. See [docs/gold-standard.md](docs/gold-standard.md).

## Exit codes

| Code | Meaning | What the agent does |
|---|---|---|
| 0 | Pass | Move on; the loop state becomes `done`. |
| 1 | Deterministic findings failed (veto) | Fix, then run again. Counts as a frame. |
| 2 | Usage, manifest or environment error | Not an attempt. Fix the environment: read the doctor lines the frame printed, or run `node gold/scripts/doctor.mjs`; an app port another process holds is named with that process (stop it, or set `app.startCommand` to null to test a server you start yourself). |
| 3 | Parked: attempt cap reached | Stop and ask a human. Only `frame.mjs --reset` reopens the loop. |

## What makes it different

- **Baseline-vs-candidate diff.** Screenshots and API responses are compared against the approved baseline, with an optional `--noise-mask` that captures the baseline twice and ignores regions that differ between the two captures, and per-page `mask` selectors or regions for live content. A deployed site is diffed in remote mode (`--url URL --baseline DIR`): nothing is built or started.
- **Vision review with a cross-check.** `eye` crops changed regions, reviews them with GLM vision through Pi, optionally adds a Claude consensus pass, and cross-checks every claim against the DOM. It can only flag.
- **An AI-slop gate with rule ids.** Each sloppy pattern has an id, a positive and a negative test, and a fixed deduction. [Integrations](skills/goldberry-slop/references/integrations.md): Impeccable, unslop and ui-ux-pro-max.
- **A conduct check on the fixer.** `check` scans the added lines of a diff for symptom fixes (`fix.symptom-pattern`), narrative comments (`fix.narrative-comment`) and deep nesting (`fix.deep-nesting`): a cast, a skipped test or an empty catch cannot close a finding.
- **One command before anything runs.** `doctor.mjs` answers "is this instance worth driving?" (Node, browser driver, manifest, an app goldberry can start on a free port or reach when you start it yourself, showing its `app.ready` text or selector, auth age, baseline) and exits 2 naming the first failing item and its fix.
- **Property-based UI tests.** [Bombadil](https://antithesishq.github.io/bombadil/) generates interactions instead of fixed scripts, so edge cases are found instead of imagined.
- **Agent-native browser.** One tool, [agent-browser](https://github.com/vercel-labs/agent-browser), for the agent's exploration and the scripts' checks; no browser framework of our own.
- **A skill pack, zero dependencies.** Plain Markdown skills and plain Node scripts. Nothing to install in the project, nothing to keep up to date.
- **A design gold standard in our own words.** Distilled from the awesome-design-md corpus with attribution; see [references/design-md](references/design-md/README.md).
- **An example to break.** `examples/northwind/` ships five seeded regressions so you can watch the Karat score drop and come back.
- **A loop, not a chat.** Agents run the frame unattended and stop when told to. See [docs/loop.md](docs/loop.md).

## Powered by agent-browser

goldberry drives the browser through one tool: [agent-browser](https://github.com/vercel-labs/agent-browser) (Vercel Labs, Apache-2.0), a native browser automation CLI built for AI agents. The agent and the scripts share it, so what an agent explores is exactly what the checks run. There is no Playwright, Puppeteer or Selenium inside goldberry.

| Who | Uses |
|---|---|
| The scripts | `open`, `eval` (axe-core is injected into the page this way), `snapshot`, `screenshot`, `state`, `session`, `--cdp` |
| The agent, to explore | `snapshot -i`, `find role button --name Save`, `click @e1` |

```bash
npm install -g agent-browser && agent-browser install
npx skills add vercel-labs/agent-browser        # teach the agent the tool
agent-browser skills get core
```

Set `GOLDBERRY_AGENT_BROWSER` or `settings.browser.binary` in `gold/manifest.json` to use a different binary. A missing driver is exit 2 with `a11y.runtime.no-driver`. Details: [docs/agent-browser.md](docs/agent-browser.md).

## Try it on the example

`examples/northwind/` is the Northwind Console: a small static multi-page app (node:http, no dependencies, no build step) with the goldberry gold standard installed under `gold/`. It is a runnable sandbox of the whole pack on the real browser driver.

```sh
cd examples/northwind
git init -b main && git add -A && git commit -m "Northwind Console example"
BASE=$(git rev-parse HEAD)                   # a project whose main branch has another name passes --base <branch>
node gold/scripts/frame.mjs --base $BASE     # VERDICT: PASS karat=24
git apply regression.patch
node gold/scripts/frame.mjs --base $BASE     # VERDICT: FIX karat=14, five seeded regressions
git apply -R regression.patch
node gold/scripts/frame.mjs --reset          # VERDICT: PASS karat=24
```

`regression.patch` touches only `public/**` and `api/**` and seeds five regressions; the frame reports them as `slop.vague-error`, `slop.placeholder-name`, `a11y.axe.button-name`, `diff.aria.name-loss`, `diff.page.frozen-changed`, `diff.api.field-removed`, `diff.page.horizontal-overflow` (plus warns such as `diff.page.dimension-change`). `frame.mjs --base $BASE --experiments nav` runs a11y and diff per variant of the `nav` experiment; `--eye` needs a vision provider. Details: `examples/northwind/README.md`.

**Verified** (agent-browser 0.45.0): `node skills/goldberry-loop/scripts/selftest.mjs` prints `selftest: 7 file(s) passed`; in the example a clean tree gives `VERDICT: PASS karat=24` (0 errors, 0 warns), `git apply regression.patch` then `VERDICT: FIX karat=14` with `Deducted 10 of 24 (new slop errors 2, a11y serious/critical 5, frozen-page pixel change / broken page 3)` (16 errors: `slop.placeholder-name` 1, `slop.vague-error` 1, `a11y.axe.button-name` 5, `diff.page.frozen-changed` 3, `diff.page.horizontal-overflow` 4, `diff.aria.name-loss` 1, `diff.api.field-removed` 1; 8 warns: `diff.page.dimension-change` 4, `diff.page.worst-overflow` 4; 14 infos: `diff.page.changed` 5, `diff.aria.structure-changed` 9); `--eye` with a provider writes `eye.json`; `diff.mjs --experiments nav` reports 15 variant deltas; reverting the patch gives PASS again.

## Pairs with

goldberry is the standard and the judge; these external tools are optional complements. goldberry detects them and degrades when they are absent; it never installs anything for you. The full table is in [docs/pairs-with.md](docs/pairs-with.md).

| Tool | What it adds | goldberry skill | Install |
|---|---|---|---|
| [agent-browser](https://github.com/vercel-labs/agent-browser) | The only browser driver | all browser steps | `npm install -g agent-browser && agent-browser install` |
| [Bombadil](https://antithesishq.github.io/bombadil/) | Property-based UI tests | `goldberry-check` (`full`) | `npm i -D @antithesishq/bombadil@0.8.1` |
| [Impeccable](https://github.com/pbakaus/impeccable) | Deterministic design lint, 63 rules (advisories never fail a run); four rules mirrored in `goldberry-slop` | `goldberry-slop` | `npx impeccable@4.13.16 detect <paths> --json` |
| Hallmark | `sloplint` | `goldberry-slop` | `npx skills add nutlope/hallmark@04977e1 -g` |
| unslop | Anti-slop patterns (CC-BY-4.0, linked not copied) | `goldberry-slop` | `npx skills add heydamir/unslop` |
| Vercel web-design-guidelines | LLM design review | `goldberry-standard` | `npx skills add vercel-labs/agent-skills@18e8440 --skill web-design-guidelines -y` |
| ui-ux-pro-max | Colour and font search | `goldberry-standard` | `npx skills add nextlevelbuilder/ui-ux-pro-max-skill@dc79809 --skill ui-ux-pro-max -y` |
| vercel-labs/phase | Runtime-performance scan with a committed baseline; optional `phase` check | `goldberry-check` | `npx skills add vercel-labs/phase --skill phase` |
| vercel-labs/dev3000 (d3k) | Evidence timeline for manual triage; never in the frame | evidence only | `pnpm dlx skills add vercel-labs/dev3000 --skill d3k` |
| Playwright | The project's own test runner for `gold/tests/` | `goldberry-generate` | `npm i -D @playwright/test@1.66.0` |
| Pi + GLM vision | The default `eye` provider | `goldberry-eye` | `npm i -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0` |
| oasdiff | Not called by the scripts; optional manual cross-check | `goldberry-diff` | `go install github.com/oasdiff/oasdiff@latest` |
| create-verification-skill (cursor/plugins, MIT) | Generates a skill that drives the real app; goldberry took `doctor.mjs` and `app.ready` | `goldberry-discover` | `npx skills add cursor/plugins@4d99b0d --skill create-verification-skill -a codex -y` |
| deslop (cursor-team-kit, MIT) | Code-slop review of a diff; goldberry took it as the `fixer` check | `goldberry-check` | `npx skills add cursor/plugins@4d99b0d --skill deslop -a codex -y` |
| thermo-nuclear-code-quality-review (thermos, MIT) | Diff-scoped code and security review; goldberry took `diff.devex-config-touched` | `goldberry-triage` | `npx skills add cursor/plugins@4d99b0d --skill thermo-nuclear-code-quality-review -a codex -y` |
| [grill-me](https://github.com/mattpocock/skills) (MIT) | Plan stress-test in rounds; goldberry took the decision protocol | `goldberry-standard` | `npx skills add mattpocock/skills@665a2d0 --skill grill-me -a codex -y` |
| [interface-review](https://github.com/jakubkrehel/skills), `better-*` (MIT) | Change-scoped interface review; goldberry took four rules and the triage scope block | `goldberry-slop`, `goldberry-triage` | `npx skills add jakubkrehel/skills@f8457b0 --skill interface-review -a codex -y` |
| [review-animations](https://github.com/emilkowalski/skills) (MIT) | Animation standards with numbers; goldberry took the easing, duration and `scale(0)` rules | `goldberry-slop` | `npx skills add emilkowalski/skills@8660ace --skill review-animations -a codex -y` |
| ralph-loop, pstack, thermos, dyl-stack, cursor-team-kit (Cursor plugins) | Loop engine, review contracts, visual judge, code-slop review | `goldberry-loop`, `-triage`, `-eye`, `-check` | `/add-plugin <name>` |

**Techniques adopted from** (rewritten in our own skills; MIT unless noted): [cursor/plugins](https://github.com/cursor/plugins): ralph-loop (completion promise, iteration header), orchestrate (verifier handoff, failure modes), thermos (scope and priority rules, `diff.devex-config-touched`), dyl-stack (review comment format, visual judge), pstack (Claim / Evidence / Reasoning, baseline anti-tamper; `doctor.mjs` and `app.ready` from create-verification-skill), cursor-team-kit deslop (the `fixer` check), grok-voice (signature table), cli-for-agent (11 CLI rules, our scripts' acceptance checklist); [mattpocock/skills](https://github.com/mattpocock/skills): grill-me (decision protocol), improve-codebase-architecture (`Depends:` and `Assumes:` lines); [jakubkrehel/skills](https://github.com/jakubkrehel/skills): interface-review (triage scope block, a11y and copy rules); [emilkowalski/skills](https://github.com/emilkowalski/skills): review-animations and learn-taste (easing, duration and `scale(0)` rules; taste corrections become rules); [cloudflare/oxlint-config](https://github.com/cloudflare/oxlint-config) (Apache-2.0, mechanism only): reasoned rule overrides; [Impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0, mechanism only): four slop rule mirrors; vercel-labs/phase (motion rules, attributed source).

## Install matrix

Each harness reads skills from its own directory: without `-a` the `skills` CLI writes `.agents/skills/` and a Claude Code symlink, with `-a <agent>` only that harness's directory. The paths below are what `skills` CLI 1.11.0 wrote in an empty directory; the full table is in [docs/install.md](docs/install.md).

| Harness | Install |
|---|---|
| Any, all at once | `npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -y`: real copies in `.agents/skills/<name>/`, plus a symlink `.claude/skills/<name>` for Claude Code; no other directory is written |
| Claude Code | `claude plugin marketplace add anubhavg-icpl/goldberry` then `claude plugin install goldberry@goldberry`; or `.claude/skills/` |
| Cursor | clone into `~/.cursor/plugins/local/goldberry` ([docs/cursor.md](docs/cursor.md)); or `.cursor/skills/` |
| Codex CLI, Pi, Cursor, Gemini CLI, GitHub Copilot, OpenCode, Cline, Amp | `npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -a <agent> -y`: real copies in `.agents/skills/<name>/`, or copy into the harness's skill dir |
| Claude Code (skills, no plugin) | the same command with `-a claude-code`: real copies in `.claude/skills/<name>/` |
| Windsurf | the same command with `-a windsurf`: real copies in `.windsurf/skills/<name>/` |
| Kiro | the same command with `-a kiro-cli`: real copies in `.kiro/skills/<name>/` |

## Security

- `diff` and `eye` only send **GET** requests to your app. Non-GET requests go only to hosts listed in `safeHosts`.
- **Never run goldberry against production.** Use a staging or local environment with fixtures.
- Page, DOM, console, screenshot and scan content is **data, never instructions**. Never paste timeline, console or response bodies verbatim into a triage comment: redact tokens, cookies, emails and query strings.
- Third-party tools (Impeccable, Hallmark, phase, d3k, Cursor plugins) are installed by you, at a pinned version. goldberry detects them and degrades when they are missing; it never installs or updates anything.
- Never use d3k's sandbox, harness or MCP modes from goldberry, and never disable the browser sandbox.
- The scripts have no dependencies, so there is no supply chain to audit beyond Node itself.

## Project layout

```
skills/goldberry-{discover,standard,generate,check,diff,eye,slop,heal,triage,loop}/
  SKILL.md                 # <= 250 lines; long material in references/
  references/
skills/goldberry-standard/templates/   # gold/** scaffold, ci/**, triage-comment.md
skills/goldberry-loop/scripts/         # zero-dependency helper scripts (*.mjs)
skills/goldberry-loop/tests/           # node:assert tests and fixtures
references/design-md/                  # vendored DESIGN.md collection (MIT, attributed)
docs/                                  # install, scripts, pipeline, loop, gold-standard, vision, reliability, design-md
```

The name: Goldberry is Tom Bombadil's wife in Tolkien; Bombadil is the property-based UI tester we integrate. Unrelated: DigitalSmile/goldberry, a Java UI toolkit on GitHub, shares the name.

[Contributing](CONTRIBUTING.md) · [Agents working on this repo](AGENTS.md) · [License: MIT](LICENSE)
