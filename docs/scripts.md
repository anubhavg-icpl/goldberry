# Scripts reference

Every script, flag, exit code, artifact and setting of goldberry. The scripts are plain Node ESM with no dependencies; the `goldberry-standard` skill copies them from `skills/goldberry-loop/scripts/` into a project as `gold/scripts/`. Run them as `node gold/scripts/<name>.mjs`. If this page and a script disagree, that is a bug: fix both.

Every script run on its own prints `run <id> -> gold/runs/<id>` as its first line and writes its artifacts there; inside a frame only `frame.mjs` prints it and the stage scripts stay silent.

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
| `quick` | slop, openapi, trace, guard |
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

`--dry-run` prints the stage commands and `VERDICT: DRY-RUN karat=na …`. `eye.mjs --dry-run` and `report.mjs --dry-run` validate one run and print their plan with exit 0. The exit code is the frame's: 0 PASS, 1 FIX, 2 ENV-ERROR, 3 PARKED. A stage that exits 1 without writing its artifact is an environment error (exit 2). See [loop.md](loop.md).

### `check.mjs`

```
node gold/scripts/check.mjs [--base REF] [--level quick|standard|full] [--only slop,openapi,trace,guard,a11y,tests,bombadil] [--experiments <flags|all>] [--fail-on error|warn] [--reset-attempts]
```

| Flag | Effect |
|---|---|
| `--base REF` | Git ref the change is measured against (used by `guard` and `trace`). |
| `--level` | Which checks run (default `standard`). |
| `--only` | Run just these checks. |
| `--experiments` | Re-run `a11y` + `tests` for each variant of the listed flags, or `all`. Fails with `exp.parity-failed`. |
| `--fail-on` | Lowest severity that fails the run (default `error`). |
| `--reset-attempts` | Clear the attempt counters (after a human decides). |

If nothing answers at `settings.app.baseUrl`, `check.mjs` starts the candidate app with `settings.app.startCommand` on `ports.candidate` and stops it when the check ends: a project does not need a running server.

Every script accepts `--help` (usage with examples) and `--dry-run`; an unknown option fails with the correct invocation. Summary lines:

| Script | Last line |
|---|---|
| `check.mjs` | `check: <runId> karat=<k> errors=<n> warns=<n> parked=<n>` |
| `diff.mjs` | `diff: <runId> pages=<n> changed=<n> broken=<n> errors=<n> warns=<n> parked=<n>` |
| `eye.mjs` | `eye: <runId> regions=<reviewed> findings=<n> unreviewed=<n> inconclusive=<n>[ confirmed=<n>][ deltas=<d>]` |
| `report.mjs` | `report: <runId> karat=<k> errors=<n> warns=<n> parked=<n>` |

`a11y.mjs` is a stage run by `check.mjs`, not user-facing; its summary line is `a11y: <runId> pages=<n> violations=<n> errors=<n> warns=<n>`.

Writes `check.json` with `checks[]`, `findings[]`, `attempts[]` and `experiments[]`.

Checks: `slop` (rule ids under `slop.*`), `openapi` (breaking changes), `trace` (`trace.acceptance-unautomated`, `trace.acceptance-no-automation`, `trace.standard-uncompiled`, `trace.needs-decision`, `trace.component-without-unit-test`), `guard` (P3: `guard.gold-and-app-mixed`, `guard.test-weakened`), `a11y` (axe-core injected into the page through agent-browser `eval`; serious and critical), `tests` (the project's own Playwright runner on `gold/tests/`, plus `tests.unitCommand`; a failure is `tests.unit-failed`), `bombadil` (property-based), `phase` (optional: vercel-labs/phase, a deterministic runtime-performance source scan; `node <phase skill>/scripts/scan.mjs --json --baseline phase-baseline.json --diff <ref> <paths>`, only new `critical` findings count; findings `phase.<signal>`; `phase.not-installed` carries the hint `npx skills add vercel-labs/phase --skill phase`; `phase.failed` when the scan crashes). Enable with `settings.phase.enabled` or `--only phase`.

### `diff.mjs`

```
node gold/scripts/diff.mjs [--base REF] [--run-id ID] [--only pages,api] [--pages a,b] [--baseline DIR] [--save-baseline] [--experiments <flags|all>]
```

| Flag | Effect |
|---|---|
| `--base REF` | Git ref to build the baseline from. |
| `--run-id ID` | Put output in `gold/runs/<ID>/`. |
| `--only` | `pages`, `api` or both. |
| `--pages a,b` | Only these page ids from `gold/manifest.json`. |
| `--baseline DIR` | Use a saved baseline directory instead of building one. |
| `--save-baseline` | Write the candidate screenshots and API responses as the new baseline. |
| `--experiments` | Diff every variant of the listed flags, or `all`; visual deltas become `exp.delta` review items. |

Writes `diff.json` with `pages[]`, `api[]`, `experiments[]` and `perf[]`. Rule ids: see the [complete list](#rule-ids). `--noise-mask` captures the baseline twice and ignores regions that differ between the two captures.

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

The scripts' `--help` is the source of truth; the human-readable version is [check-rules.md](../skills/goldberry-check/references/check-rules.md).

| Prefix | Rule ids |
|---|---|
| `slop.` | one id per rule in [slop-rules.md](../skills/goldberry-slop/references/slop-rules.md), plus `parse-error` for a file that cannot be parsed |
| `a11y.` | `axe.<rule>` (for example `axe.button-name`, `axe.color-contrast`, `axe.label`), `icon-button-name`, `img-alt`, `outline-none`, `placeholder-as-label`, `positive-tabindex`, `no-axe`, `runtime.no-driver`, `runtime.unreachable`, `stage-crashed` |
| `openapi.` | `path.removed`, `method.removed`, `param.removed`, `param.type-changed`, `param.became-required`, `param.added-required`, `param.enum-narrowed`, `request.field-removed`, `request.field.type-changed`, `request.field.became-required`, `request.field.enum-narrowed`, `response.field.removed`, `response.field.type-changed`, `response.field.enum-changed`, `response.removed`, `response.removed-non-2xx`, and the informational `path.added`, `method.added`, `param.added-optional`, `param.enum-extended`, `request.field.added`, `response.added`, `response.field.added`, `description.changed`, `ref-external` |
| `trace.` | `acceptance-unautomated`, `acceptance-no-automation`, `component-without-unit-test`, `standard-uncompiled`, `needs-decision` |
| `guard.` | `gold-and-app-mixed`, `test-weakened` |
| `tests.` | `playwright-failed`, `unit-failed`, `config-missing` |
| `bombadil.` | `violations`, `failed`, `not-installed`, `unsupported-platform` |
| `phase.` | `<signal>`, `not-installed`, `failed` |
| `diff.page.` | `frozen-changed`, `regressed`, `visual-changed`, `pixel-changed`, `pixel-diff`, `changed`, `broken`, `horizontal-overflow`, `dimension-change` |
| `diff.aria.` | `name-loss`, `structure-changed` |
| `diff.api.` | `field-removed`, `field-added`, `type-changed`, `value-changed`, `error-introduced`, `status-5xx`, `status-changed`, `unreachable`, `write-skipped` |
| `diff.` | `no-baseline` |
| `exp.` | `parity-failed`, `control-failed`, `variant-unreachable`, `delta` (review) |
| `perf.` | `<metric>-budget`, `<metric>-regressed` (warn-only) |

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
| `app.baseUrl`, `app.startCommand`, `app.installCommand`, `app.readyPath` | How to start and reach the app. |
| `baseline.ref`, `baseline.worktreeDir` | The git ref the baseline is built from and where its worktree lives. |
| `browser.binary` | The agent-browser binary (default `agent-browser`). `GOLDBERRY_AGENT_BROWSER` overrides it. |
| `capture.viewports`, `capture.themes`, `capture.pixelThreshold`, `capture.minRegionArea` | What `diff` captures and how much change counts. |
| `capture.ignore.apiFields`, `capture.ignore.pagePaths` | Noise filtering for the API and page diff. |
| `safeHosts` | The only hosts non-GET requests may be sent to. |
| `protected` | The gold files `guard` protects. |
| `attempts.max` | Failed fix attempts per finding before parking (default 2). Loop `maxFrames` = `attempts.max + 1`. |
| `tests.playwrightCommand`, `tests.unitCommand` | The project's own runners for `gold/tests/` and `gold/unit/`; `null` disables one; a unit failure is `tests.unit-failed`. |
| `perf` | Budgets: `lcp: 2500`, `cls: 0.1`, `ttfb: 800`, `fcp: 1800`, `regressionRatio: 1.25`. |
| `vision.primary.*`, `vision.second`, `vision.consensus` | The `eye` providers. A gold-file change: propose it, a human applies it. |
| `slop.include`, `slop.exclude`, `slop.tokensFile`, `slop.allowEmoji` | What the slop gate scans and allows. |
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
