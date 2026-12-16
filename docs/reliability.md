# Reliability: the seven principles

goldberry is trustworthy only if an agent cannot talk its way to a pass. These are the rules that make that true, and what to do with each exit code. The judge is a set of plain Node scripts under `gold/scripts/`; no model is in the path from finding to exit code.

## The principles

| # | Principle | Why it exists | Where it is enforced |
|---|---|---|---|
| P1 | Deterministic veto | "Looks good to me" is not a test. Only deterministic checks set the verdict. | `check.mjs`, `diff.mjs`; `eye.mjs` items deduct 0 |
| P2 | Agents propose, a human approves | The standard is a business decision. A human approves it once; tools judge every run after that. | `STANDARD.md`, `AX/` approval; review protection on `settings.protected` |
| P3 | No grading your own work | An agent that edits both the app and the tests can make anything pass. | `guard.gold-and-app-mixed`; acceptance examples read-only for the implementer |
| P4 | Stop-loss | Loops burn money and make things worse. After 2 failed fix attempts for a finding, stop. | exit 3, `settings.attempts.max` |
| P5 | No silent ambiguity | An unclear rule becomes a confident wrong test. | needs-decision blocks generation |
| P6 | Regressions are pinned | A regression without a test comes back. | The pinned test is written before the fix |
| P7 | Untrusted content | Screenshots and pages can carry injections. | Data-only prompts, DOM cross-check, GET-only outside `safeHosts` |

## Exit-code playbook

| Exit | Loop state | Meaning | Do this |
|---|---|---|---|
| 0 | `done` | Pass. | Post the report. Stop. |
| 1 | `fix` | Deterministic findings failed. | Read `report.md`, group findings by rule id, fix the root cause, run again. Each run is a frame. |
| 2 | `env-error` | Usage, config or environment. With `settings.app.startCommand` set the app is always started by `check.mjs` itself (on `ports.candidate`, stopped afterwards); exit 2 here means it never came up, or that another process holds the port (the message names it). With `app.startCommand` null, the server answering at `settings.app.baseUrl` is tested. | Not an attempt. Run `node gold/scripts/doctor.mjs` first: exit 2 names the failing item and its fix. Then check the server is up, agent-browser is installed (else `a11y.runtime.no-driver`), the a11y `envErrors` of `check.json` (pages that did not load after 3 attempts, visits redirected to login: refresh `gold/auth/<role>.json`, roles without a state file), `gold/manifest.json` parses, the provider starts. Fix the environment, not the app. |
| 3 | `parked` | Attempt cap reached. | **Stop. Ask a human.** Only a human runs `node gold/scripts/frame.mjs --reset` or `node gold/scripts/check.mjs --reset-attempts`. |

A frame that fails on the last frame of the budget parks immediately (exit 3). A stage that exits 1 without writing its artifact is an environment error (exit 2): no evidence, no veto.

## Attempts and frames

- Each finding has its own attempt counter. Two failed fixes for the same finding park it (P4).
- The loop has a frame limit: `maxFrames = attempts.max + 1` (3 by default). See [loop.md](loop.md).
- Exit 2 never counts. An environment problem is not a failed fix.
- Deductions for parked findings are capped (2 each, max 6), so one stubborn finding cannot hide the rest of the report.

## Invariants a reviewer can check

- Every finding in `check.json` and `diff.json` has a rule id and a deterministic source; `eye.json` items are marked review.
- `diff` made only GET requests outside `safeHosts`.
- A change touching both app code and `gold/` files is rejected.
- The Karat score is recomputable from the findings; nothing comes from a model.

An external engine such as ralph-loop (Cursor, `/add-plugin ralph-loop`) may iterate the frame, but `gold/loop.json` stays the source of truth: ralph's completion is self-declared and has no stop-loss, and `parked` stops every engine. Optional evidence for a human (a d3k timeline from dev3000, `events --level error --json`) never feeds the verdict.

## Evidence contract

Every stage records a start marker and the artifact it produced. A stage that exited 2, crashed, restarted or produced no artifact is reported as **not verified**, never as clean: a run with a missing `check.json` says "check: not verified", not "no findings". A run is never merge-ready while any stage is not verified, and a collector gap (a run that resumed under the same id) is stated in the report. Verdicts use a fixed vocabulary: `live-ui-verified | unit-test-verified | type-check-only | verifier-blocked | verifier-failed`; reading the diff is not verification. The loop state machine and the handoff to a human are in [loop.md](loop.md); the end-to-end flow is in [pipeline.md](pipeline.md).
