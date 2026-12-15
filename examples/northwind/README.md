# Northwind Console: the goldberry example project

A small static multi-page app (node:http, no dependencies, no build step) with the goldberry
gold standard installed under `gold/`. It proves the whole pack end to end on a real project with
the real browser driver, and it is a runnable sandbox: a clean tree scores `VERDICT: PASS karat=24`,
and `regression.patch` seeds five regressions that the frame lists with their rule ids.

```
server.js             node:http server: public/ as static files, api/*.json under /api/ (GET only)
public/               index.html (dashboard), alerts.html, endpoints.html, settings.html, styles.css, app.js
api/                  alerts.json, endpoints.json, users.json
gold/                 the gold standard (manifest.json, STANDARD.md, ACCEPTANCE.md, DESIGN.md, copy.md, scripts/)
regression.patch      five seeded regressions against public/** and api/** (never gold/**)
```

The app follows `gold/DESIGN.md`: one accent, hairline separators, flat surfaces, no gradients,
glow, emoji or placeholder names. `?gbxp=nav:B` renders the sidebar variant B (experiment `nav`),
`?fixture=empty` renders the alerts list empty (page state `alerts` / `empty`).

## Prerequisites

- Node >= 22 (the agent-browser launcher needs it; the scripts run on Node >= 20).
- agent-browser on PATH: `npm install -g agent-browser && agent-browser install`.
- A git repository: the scripts measure the working tree against `--base <sha>` in a worktree. The commands below use `--base <sha>`; a project whose main branch has another name passes `--base <branch>`.

## The three commands

Copy the directory, then make it a git repository and note the clean commit:

```sh
cd examples/northwind
git init -b main && git add -A && git commit -m "Northwind Console example"
BASE=$(git rev-parse HEAD)
```

### 1. The clean tree passes

```sh
node gold/scripts/frame.mjs --base $BASE
```

Expected last line: `VERDICT: PASS karat=24 run=<project>/gold/runs/<runId>`. check (lint, trace,
a11y/axe), diff (screenshots, ARIA, the three APIs against a worktree of `$BASE`) and report all
run; nothing is left listening afterwards.

The clean tree passes at 24K and still shows two or three `perf.cls-interactive-moved` warnings at mobile width, depending on load timing: the dashboard section always moves about 39 px after paint, and a form on the alerts or the settings page about 37 px. They are real layout shifts in the example app and stay in as a live demonstration of the rule.

### 2. Five seeded regressions fail with their rule ids

```sh
git apply regression.patch
node gold/scripts/frame.mjs --base $BASE
```

Expected: `VERDICT: FIX karat=14` (exit 1); `report.md` opens with `Deducted 10 of 24 (new slop
errors 2, a11y serious/critical 5, frozen-page pixel change / broken page 3)`. The patch touches only `public/**` and `api/**`
(guard rejects a change that mixes app code with gold files):

| Seeded regression | Files | Rule ids reported |
| --- | --- | --- |
| AI-slop copy: "Something went wrong" + the placeholder name "John Doe" | public/alerts.html | `slop.vague-error`, `slop.placeholder-name` |
| The endpoint row button loses its accessible name (icon only, no aria-label) | public/app.js | `a11y.axe.button-name`, `diff.aria.name-loss` |
| The dashboard's first KPI tile changes colour and position (dashboard is `frozen: true`) | public/styles.css | `diff.page.frozen-changed` |
| `api/alerts.json` loses the field `notified` | api/alerts.json | `diff.api.field-removed` |
| A 960px-wide alerts table overflows the mobile viewport | public/styles.css, public/alerts.html | `diff.page.horizontal-overflow` |

Pixel, overflow and axe findings appear once per affected page x viewport (and per state of
the alerts page); `diff.aria.name-loss` is one finding per page and state that lists the viewports
(`5 element(s) lost their accessible name (desktop, tablet, mobile): …`). `report.md` groups them. The warns and infos around them (`diff.page.dimension-change`,
`diff.page.changed`, `diff.aria.structure-changed`) are consequences of the same regressions and
never deduct.

### 3. Reverting the patch passes again

```sh
git apply -R regression.patch
node gold/scripts/frame.mjs --base $BASE
```

Expected: `VERDICT: PASS karat=24`. (After a FIX the loop is in state `fix`; a PASS moves it to
`done`. `--reset` starts a new loop at any time.)

## What a run dir contains

Every frame writes `gold/runs/<runId>/`:

| File | Written by | Content |
| --- | --- | --- |
| check.json | check.mjs | guard, slop, openapi, trace, a11y, tests, bombadil: status, summary and findings per check |
| a11y-result.json | a11y.mjs | the axe audit: visits, violations, fingerprints |
| diff.json | diff.mjs | per page x viewport x state: pixel regions, document size, overflow flag, ARIA diff, perf; per endpoint: field diffs; experiment deltas |
| capture.json, pages/, api/, crops/ | diff.mjs | the screenshots, ARIA snapshots and JSON of baseline and candidate, plus the annotated crops of every changed region |
| eye.json | eye.mjs | the vision review per region (only with `--eye`) |
| report.json, report.md | report.mjs | the Karat score, every deterministic finding with its fix, the review-only eye items |
| triage-input.md | report.mjs | the findings in the form the fix step consumes |
| pipeline.json | report.mjs | the stage order with exit codes and timings |

Frame output (stderr) is one line per stage plus the result line of each script, for example for
the patched tree:

```
[goldberry loop lp-20261215-090448-a67c52b2 frame 1/3. To finish: VERDICT: PASS from the script, never self-declared.]
loop lp-20261215-090448-a67c52b2 frame 1/3 state=idle
run 20261215-090448-631c -> gold/runs/20261215-090448-631c
a11y: 20261215-090448-631c pages=12 violations=5 errors=5 warns=0
check: 20261215-090448-631c karat=17 errors=7 warns=0 parked=0
stage check: 1 (7 errors)
diff: 20261215-090448-631c pages=15 changed=11 broken=0 errors=9 warns=6 parked=0
stage diff: 1 (9 errors, 6 warnings, 13 infos)
stage eye: not run (--eye not given)
report: 20261215-090448-631c karat=14 errors=16 warns=4 parked=0
stage report: 1 (karat 14/24)
loop lp-20261215-090448-a67c52b2 state=fix: fix the findings in <project>/gold/runs/20261215-090448-631c/report.md, then run again (frame 2/3)
VERDICT: FIX karat=14 run=<project>/gold/runs/20261215-090448-631c
```

`gold/loop.json` holds the loop state (`idle|fix|env-error|parked|done`, frame count, history);
`gold/state.json` counts the attempts per finding. `gold/runs/`, `gold/worktrees/`, `gold/loop.json`,
`gold/state.json` and `gold/auth/` are gitignored.

## Extending it

- `node gold/scripts/frame.mjs --base $BASE --eye` adds the vision review between diff and report. `--eye` needs a vision provider that a human installs and configures: Pi with a Z.ai key (`npm i -g --ignore-scripts @earendil-works/pi-coding-agent`) or the Claude CLI (`eye.mjs --provider claude`). Without one the frame exits 2 (environment error) and writes no report; goldberry never installs it.
  The default setup:
  eye.mjs sends the crops of every changed region to the `pi` provider named in
  `settings.vision` (`zai/glm-5.4`, key in `ZAI_API_KEY`) and writes `eye.json`. Eye items are
  review-only: they never change the verdict. A fake
  `pi` first on PATH (`{"findings":[]}` on stdout) proves the wiring: `stage eye: 0 (no findings)`
  and `eye: <runId> regions=<n> findings=0 unreviewed=<n> inconclusive=<n>`.
- `node gold/scripts/diff.mjs --base $BASE --experiments nav` captures every page and endpoint a
  second time as variant `nav:B` (`?gbxp=nav:B`) and compares it with the control candidate:
  `diff.json` gets `experiments[0].deltas` (here the sidebar of every page) and `exp.delta`
  findings; a variant that breaks something the control passes is `exp.parity-failed`.
  `node gold/scripts/frame.mjs --base $BASE --experiments nav` runs a11y and diff per variant.
- `node gold/scripts/check.mjs --base $BASE --level quick --dry-run` and `--help` on every script
  print their plan and exit 0.

`gold/README.md` is the goldberry template: its `gold/tests`, `gold/unit`, `gold/properties.ts`
and `gold/playwright.config.ts` rows do not apply here (`tests.playwrightCommand` and
`tests.unitCommand` are null, every acceptance example is `manual:`).
