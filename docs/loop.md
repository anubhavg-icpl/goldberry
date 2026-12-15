# The loop (`gold/scripts/frame.mjs`)

The frame is deterministic: `check -> diff -> (eye) -> report`. The agent loops around it. `node gold/scripts/frame.mjs` executes the whole frame in one run directory, records the outcome in `gold/loop.json`, and ends with one line:

```
VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<runDir>
```

```
node gold/scripts/frame.mjs [--base REF] [--level quick|standard|full] [--experiments <flags|all>] [--eye] [--skip check,diff,eye,report] [--reset] [--out PATH]
```

`--eye` needs a vision provider that a human installs and configures: Pi with a Z.ai key (`npm i -g --ignore-scripts @earendil-works/pi-coding-agent`) or the Claude CLI (`eye.mjs --provider claude`). Without one the frame exits 2 (environment error) and writes no report; goldberry never installs it.

## State machine

`gold/loop.json`:

```json
{
  "loopId": "…",
  "state": "idle | fix | env-error | parked | done",
  "frameCount": 0,
  "maxFrames": 3,
  "lastExit": 0,
  "lastRunId": "…",
  "lastKarat": 24,
  "history": [{ "at": "…", "runId": "…", "exit": 0, "karat": 24, "state": "done" }],
  "startedAt": "…",
  "updatedAt": "…"
}
```

Settings come from `"settings"` in `gold/manifest.json`; there is no other config file.

## Frame output

```
[goldberry loop <loopId> frame <n>/<max>. To finish: VERDICT: PASS from the script, never self-declared.]
loop <loopId> frame <n>/<maxFrames> state=<state>
run <runId> -> gold/runs/<runId>
stage <name>: <exit> (<summary>)
VERDICT: <PASS|FIX|PARKED|ENV-ERROR> karat=<k> run=<runDir>
```

`--dry-run` prints the stage commands and `VERDICT: DRY-RUN karat=na …`. `eye.mjs --dry-run` and `report.mjs --dry-run` validate one run and print their plan with exit 0.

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

## Transition table

| State | Exit | Next state | Notes |
|---|---|---|---|
| `idle` | 0 | `done` | First frame passed. |
| `idle` | 1 | `fix` | `frameCount` 1. |
| `idle` | 2 | `env-error` | `frameCount` unchanged. |
| `idle` | 3 | `parked` | Only if attempts were already capped. |
| `fix` | 0 | `done` | |
| `fix` | 1 | `fix` | `frameCount` + 1. |
| `fix` | 1, on the last frame of the budget | `parked` | Exit 3. A frame that fails while using the last frame parks immediately. |
| any | stage exits 1 without writing its artifact | `env-error` | Exit 2. No evidence, no veto. |
| `fix` | 1 and a finding is parked | `parked` | Exit becomes 3. |
| `fix` | 2 | `env-error` | `frameCount` unchanged. |
| `fix` | 3 | `parked` | |
| `env-error` | 0 | `done` | |
| `env-error` | 1 | `fix` | |
| `env-error` | 2 | `env-error` | Still broken. |
| `env-error` | 3 | `parked` | |
| `parked` | any run without `--reset` | `parked` | The scripts refuse with exit 3 and does not run the frame. |
| `parked` | `--reset` | `idle` | Human only. `frameCount` and attempt counters reset. |

## Alternative loop engines

On Cursor, [ralph-loop](https://github.com/cursor/plugins) can drive the iteration instead of the agent reading the `VERDICT:` line itself: `/add-plugin ralph-loop`, then `Start a ralph loop: "<prompt>" --max-iterations N --completion-promise "GOLD COMPLETE"` with the goldberry-loop prompt as `<prompt>`. It is optional: its stop hook is Cursor-only. Whatever turns the crank, **`gold/loop.json` stays the source of truth**, because ralph's completion is self-declared and it has no stop-loss: an engine never writes the state, it only runs `frame.mjs` and reacts to its exit code, and the frame output, not the agent's word, gates the completion promise. A parked state stops every engine. A corrupt or unreadable state file stops the loop too; never loop on an unreadable state.

An `env-error` (exit 2) starts with `node gold/scripts/doctor.mjs`: exit 2 names the failing item and its fix. Fix that, then rerun the frame.

The loop's opening prompt uses the four-line overnight contract (from pstack): goal, "done means", permissions, escape hatch. Every re-prompt carries the header `[Goldberry loop iteration N. To complete: <condition>. Stop-loss: <remaining budget>.]`.

## Attempt accounting

Two limits, two scopes:

- **Per finding: `AttemptTracker`.** Every finding id carries its own counter. A fix that does not clear it adds one. At `attempts.max` (2 by default) the finding is parked: exit 3, and the agent must stop and ask a human (P4). Findings that pass clear their counter.
- **Per loop: `maxFrames`.** `maxFrames = attempts.max + 1` (3 by default). Each exit 1 counts as a frame; exit 2 never does. The loop parks when it runs out of frames.

`node gold/scripts/check.mjs --reset-attempts` clears finding counters; `frame.mjs --reset` reopens the loop. Both are for a human.

## Roles

| Role | Does | Never |
|---|---|---|
| proposer | writes acceptance examples from the spec | writes code |
| compiler | turns examples into tests | edits the examples |
| fixer | repairs findings the report names | edits gold files |
| reviewer | reads the report, decides what the fixer does next | declares a pass |
| human approver | approves the standard, resets a parked loop | is replaced by a model |

The agent reads `gold/loop.json` and the `VERDICT:` line. It never decides the state itself.

## Handoff to a human

When the loop parks, the agent stops and posts this, filled from the last run:

```markdown
## Parked: human needed

- Loop: <loopId>, frame <frameCount>/<maxFrames>, run <lastRunId>
- Karat: <lastKarat>/24
- Parked findings (attempt cap reached):
  - <rule id> on <page or file>: what was tried (1), what was tried (2)
- Open findings: <count>, by rule id
- Last report: gold/runs/<lastRunId>/report.md

Decide one: (a) accept as is, (b) change the standard, (c) run `frame.mjs --reset`.
```

Never fix around a parked finding, never edit gold to make it pass, never reset the loop yourself.

When the remaining fix needs a decision or a gold change, append a fix plan per finding (Problem with verbatim code and `file:line`, Target, Conventions to follow, Steps, Boundaries, Verification), the shape in [loop-protocol.md](../skills/goldberry-loop/references/loop-protocol.md). Whoever runs it stops and reports when a step no longer matches the code.

## Nightly, unattended

```
node gold/scripts/frame.mjs --level full --experiments all --eye --out reports/nightly
```

The nightly job never fixes. For every non-PASS run it files one issue with the handoff above and stops.

## A worked example: three frames, then parked

Start: `state: idle`, `frameCount: 0`, `maxFrames: 3`.

**Before the first frame.** No server needs to be running: with `app.startCommand` set, `check.mjs` always starts the candidate itself with `app.startCommand` on `ports.candidate` and stops it when the check ends; a port another process already holds is an environment error (exit 2) naming that process, never a server goldberry tests. With `app.startCommand` null, the server you started at `settings.app.baseUrl` is the one tested.

**Frame 1.** `node gold/scripts/frame.mjs --base origin/main`. Exit 1: `slop.gradient-hero` (dashboard), `diff.page.horizontal-overflow` (settings at 390px). Karat 22. State `fix`, `frameCount` 1. The fixer fixes both.

**Frame 2.** Exit 1: the overflow is gone; `slop.gradient-hero` is still there. Karat 23. Attempts for `slop.gradient-hero`: 1. State `fix`, `frameCount` 2. The fixer tries again.

**Frame 3.** Exit 1 with the same finding. Attempts: 2 = `attempts.max`, so the finding is parked and the exit becomes 3. Karat 22 (2 for the parked finding). State `parked`.

```
VERDICT: PARKED karat=22 run=gold/runs/01J…
```

The agent posts the handoff. A human looks, decides the gradient is intended, changes the standard (or accepts), and runs `frame.mjs --reset`. State `idle`; the next frame passes and the state is `done`.

Optional evidence: when the project already runs under dev3000 (d3k, installed with `pnpm dlx skills add vercel-labs/dev3000 --skill d3k`, pre-1.0 and not for CI), `events --level error --json` can be attached to the handoff for a runtime behaviour the screenshots do not explain, and `browser capture` + `compare` serves as manual performance triage. Both are evidence for the human, never an input to the verdict. Redact tokens, cookies, emails and query strings before pasting any of it.

Related: [pipeline.md](pipeline.md), [reliability.md](reliability.md).
