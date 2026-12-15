# Loop protocol

The scripts stay deterministic; the agent loops around it. `node gold/scripts/frame.mjs` executes one frame (check -> diff -> eye -> report) and writes the next state; the agent reads it and acts.

## State machine

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> done: exit 0
    idle --> fix: exit 1 (frameCount++)
    idle --> env_error: exit 2 (no attempt)
    idle --> parked: exit 3
    fix --> done: exit 0
    fix --> fix: exit 1 (frameCount++)
    fix --> env_error: exit 2 (no attempt)
    fix --> parked: exit 3, or a failing frame on the last frame of the budget
    env_error --> done: exit 0
    env_error --> fix: exit 1 (frameCount++)
    env_error --> env_error: exit 2 (no attempt)
    env_error --> parked: exit 3
    parked --> idle: human runs with --reset
    done --> [*]
    state "env-error" as env_error
```

State file `gold/loop.json` — written by `frame.mjs`, read by the agent, never decided by the agent:

```
{ loopId: "lp-<UTC>-<8 hex>", state: "idle|fix|env-error|parked|done", frameCount, maxFrames,
  lastExit, lastRunId, lastKarat, history: [ { at, runId, exit, karat, state } ],
  startedAt, updatedAt }
```

## Frame output

stderr, in order:

```
[goldberry loop <loopId> frame <n>/<max>. To finish: VERDICT: PASS from the script, never self-declared.]
loop <loopId> frame <n>/<maxFrames> state=<state>
run <runId> -> gold/runs/<runId>
stage check: 1 (1 error)
stage diff: 0 (karat 23/24)
stage eye: not run (--eye not given)
stage report: skipped (<reason>)
loop <loopId> state=fix: <what to do next>     (or: loop <loopId> is parked: a human must decide. After the decision run: node gold/scripts/frame.mjs --reset)
```

Last line, on stdout: `VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<absolute runDir>[ (no report: <reason>)]`; with `--dry-run`: `VERDICT: DRY-RUN karat=na run=<dir> (dry run: nothing was run)`. A stage that exits 1 without writing its artifact counts as an environment error: there is no evidence, so nothing is vetoed and the state is `env-error`.

## Transition table

| State before `frame.mjs` | Exit | State after | frameCount |
|---|---|---|---|
| `idle` (no file or new loop) | 0 | `done` | unchanged |
| `idle` | 1 | `fix` | +1 |
| `idle` | 2 | `env-error` | unchanged |
| `idle` | 3 | `parked` | unchanged |
| `fix` | 0 | `done` | unchanged |
| `fix` | 1 | `fix` | +1 |
| `fix` | 2 | `env-error` | unchanged |
| `fix` | 3 | `parked` | unchanged |
| `env-error` | 0 | `done` | unchanged |
| `env-error` | 1 | `fix` | +1 |
| `env-error` | 2 | `env-error` | unchanged |
| `env-error` | 3 | `parked` | unchanged |
| `parked` | — | refuses to run | requires `--reset` |
| `done` + a new `frame.mjs` | — | new loop (`idle` -> …) | reset |

`maxFrames = attempts.max + 1` (default 3): with two allowed fix attempts the loop runs at most three frames.

## Attempt accounting

- **Per finding (AttemptTracker in `gold/state.json`):** each finding has a `fingerprint`; every frame in which it is still open adds one `attempts`. At `attempts.max` (default 2) the finding is `parked` and `check` exits 3. `--reset-attempts` (check.mjs) / `--reset` (frame.mjs) clears it after a human decision.
- **Per loop (`maxFrames`):** the frame budget bounds the whole loop even when each frame fails on a different finding. Two guards, one goal: a fixer that keeps retrying makes the reviewer happy while the code gets worse.
- **ENV-ERROR** frames count neither as attempts nor as frames: the environment is not the code.

## Experiments in the loop

`--experiments all` (or a flag list) makes each frame re-run a11y and tests per non-control variant. The variant must be applied by an **app-side, test-only override**: the app's flag provider reads `?gbxp=<flag>:<variant>` and the optional header from the manifest, disabled in production and allowed only on staging/dev hosts. Vendor SDKs (PostHog `overrideFeatureFlags()`, Statsig `LocalOverrideAdapter`, Optimizely `setForcedDecision`) may be used as shortcuts behind that override; vendors without a verified client override (LaunchDarkly, GrowthBook, Unleash, Flipt, Flagsmith) rely on it entirely. When a frame reports `exp.variant-unreachable`, the fix is in the app's flag wiring; `exp.parity-failed` is a deterministic error like any other.

## Handoff format (state `parked`)

```
goldberry loop parked — human decision required
loop: <loopId>  frames: <frameCount>/<maxFrames>  last run: <runDir>
findings:
  - <finding id> (<fingerprint>) <rule> — <file/page> — attempts <n> — status <parked>
tried:
  - frame 1: <what was changed, for which finding>
  - frame 2: <what was changed, for which finding>
observed: <what the last report.md says about the findings>
question: <the decision needed: change the standard? accept as known issue? reset attempts with `node gold/scripts/frame.mjs --reset`? unfreeze page X?>
```

Append to the handoff a symptom -> signature -> fix table with one row per confirmed fix (`date · symptom · signature · fix · file(s)`), and classify a frame that could not run as `cap-hit | oom | network-drop | tool-error | unknown` with what was retried.

## Fix plan for the human (appended to a parked handoff)

When the remaining fix needs a decision or a gold change, append a plan the next agent or a human can run without reconstructing the context. One block per finding:

```
## Fix plan: <finding id> <rule>
Problem: <the current code, verbatim> (<file:line>)
Target: <the exact end state, in one or two sentences>
Conventions to follow: <one exemplar in the repo that already does it right, file:line>
Steps:
  1. <one change>
  2. <one change>
Boundaries: if a step no longer matches the code, stop and report instead of improvising.
Verification: `node gold/scripts/check.mjs --only <stage>` — look at <what> — done when <observable condition>.
```

Steps say what to change, never "make it pass". A plan that needs a gold file says so under Boundaries and names the human who applies it.

## Worked example: a 3-frame loop ending parked

Frame 1 — `node gold/scripts/frame.mjs --base main`
stderr: `[goldberry loop lp-7f3a frame 1/3. To finish: VERDICT: PASS from the script, never self-declared.]` / `loop lp-7f3a frame 1/3 state=idle` / `run r-101 -> gold/runs/r-101` / `stage check: 1 (3 errors)` / `stage diff: 0 (karat 23/24)` / `stage eye: not run (--eye not given)` / `loop lp-7f3a state=fix: fix the root causes in report.md, then run the same command again`; stdout: `VERDICT: FIX karat=21 run=/repo/gold/runs/r-101`
`check.json`: `f-1 a11y.icon-button-name` (`#icon-close`), `f-2 slop.gradient-text` (`Hero.tsx:12`), `f-3 a11y.img-alt` (`Avatar.tsx:30`). loop.json: `state: fix, frameCount: 1`.

Frame 2 — the fixer adds `aria-label="Close"`, replaces the gradient text with the type-scale token, adds `alt`. The `img` in `Avatar.tsx` is rendered by a third-party widget, so the fixer wraps it in a `<span role="img" aria-label>` instead.
`VERDICT: FIX karat=22K run=gold/runs/r-102`: f-1 and f-2 gone, f-3 still open (`attempts: 1`). `state: fix, frameCount: 2`.

Frame 3 — the fixer removes the wrapper and tries `title` on the widget's config prop.
`VERDICT: PARKED karat=22K run=gold/runs/r-103`: f-3 `attempts: 2`, `status: parked`, exit 3. `state: parked, frameCount: 3`.

The agent stops and sends the handoff: loop `lp-7f3a`, run `gold/runs/r-103`, finding `f-3` attempts 2, tried: wrapper span, widget `title` prop; question: "the avatar is rendered inside `<UserWidget>` with no alt API — should the widget be replaced (app change) or should this be recorded as a known issue in `a11y-known.json` (gold-only, CODEOWNERS)?"

## Resume rules

- The state persists in `gold/loop.json` across sessions. A new agent session reads `gold/loop.json` **first**, before running anything.
- `fix` or `env-error`: continue at the matching step of the procedure with the same command line.
- `parked`: do not run; hand off. Only a human's `--reset` returns the loop to `idle`.
- `done`: a new `frame.mjs` starts a new loop; do not run one unless there is a new change.
- The agent never edits `gold/loop.json`; if the file is missing or unreadable, run `node gold/scripts/frame.mjs` once and read the regenerated file.
