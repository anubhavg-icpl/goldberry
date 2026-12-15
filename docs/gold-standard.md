# The gold standard (`gold/`)

`gold/` is what a human approved once. The scripts judge every run against it (P2), and an agent cannot edit it together with app code (P3). The `goldberry-standard` skill's setup step scaffolds it from `skills/goldberry-standard/templates/gold/`.

```
gold/
├── manifest.json          # the map: pages, endpoints, roles, experiments, and "settings"
├── STANDARD.md            # the rules, each with a rule id
├── ACCEPTANCE.md          # acceptance examples, written from the spec before implementation
├── DESIGN.md              # design tokens and rules
├── copy.md                # the voice: UI strings and error messages
├── DISCOVERY.md           # every page and endpoint, cited with file:line (goldberry-discover)
├── properties.ts          # Bombadil properties
├── playwright.config.ts + tests/   # acceptance tests, run by the project's Playwright
├── unit/                  # component unit tests
├── baselines/             # a11y-known.json and saved baselines
├── scripts/               # the helper scripts incl. lint/ and vision/ (copied in at setup)
├── loop.json              # loop state (gitignored)
├── state.json             # attempt counters (gitignored)
├── auth/                  # sign-in state files (gitignored)
├── runs/<id>/             # per-run artifacts (gitignored)
└── worktrees/             # baseline worktrees (gitignored)
```

## What each part is

| Part | Format | Who writes it | Read by |
|---|---|---|---|
| `manifest.json` | JSON. Pages, endpoints, roles, experiments, viewports, and `settings` for every script | Agent during discover | every script. Spec: [manifest reference](../skills/goldberry-discover/references/manifest.md) |
| `STANDARD.md` | Markdown. Each rule has an id, a statement in plain words, how it is checked (compiled check, test or needs-decision) and its severity | Agent proposes, human approves | `trace` (`trace.standard-uncompiled`), `guard` |
| `ACCEPTANCE.md` | Markdown. Each acceptance example has an id, a role, a page, the action, and the expected result | Agent writes from the spec, before implementation | `goldberry-generate` compiles it into `gold/tests/`; `trace.acceptance-unautomated` if missing |
| `gold/tests/` | Tests in the project's own runner (Playwright by default), each named after its example id | The generator | `tests` check via `settings.tests.playwrightCommand` |
| `gold/unit/` | Component unit tests (Vitest by default) | The generator; a human approves | `settings.tests.unitCommand`; a component without one is `trace.component-without-unit-test` |
| `gold/pages/`, `gold/api/` | Screenshots per page, viewport and state; OpenAPI document and recorded GET responses | `node gold/scripts/diff.mjs --save-baseline` | `diff`, `openapi` |

## The rules of the standard

The design rules goldberry proposes live in [skills/goldberry-standard/references/design-gold-standard.md](../skills/goldberry-standard/references/design-gold-standard.md). They are written in our own words and state four things a UI must be: intuitive, responsive, production-ready and enterprise-grade.

## How approval works

1. `goldberry-discover` maps the app; the agent drafts `manifest.json`, `STANDARD.md` and `ACCEPTANCE.md`.
2. A human reviews. A rule it cannot state unambiguously is marked needs-decision and blocks generation until answered (P5). Before the review, the agent drains the list with the [decision protocol](../skills/goldberry-standard/references/decision-protocol.md): facts it looks up itself, decisions it asks in numbered rounds with a recommended answer and a named decider.
3. The human commits the gold files and protects them in review settings. From then on `guard.gold-and-app-mixed` rejects any change that edits app code and gold files together (`settings.protected` lists them).
4. To change the standard later, the agent proposes; the human applies.

## Tracing inside the standard

- `ACCEPTANCE.md`: an example may carry `- Depends: AX-001, AX-002`; `goldberry-generate` takes examples in that order (every example whose dependencies pass is ready). A cycle or an unknown id is `trace.acceptance-dependency-cycle`.
- `STANDARD.md`: a rule may carry `- Assumes: <statement> - checked by <AX id | property#name | Manual: why>`; a missing `checked by` is `trace.assumption-unchecked`. A decision that is hard to reverse gets one line under `## Decisions` with the rejected alternative.
- Turning a slop rule off is an object with a reason: `slop.rules: { "slop.glow": { "severity": "off", "reason": "...", "by": "...", "review": "YYYY-MM" } }`. A bare string is `trace.override-without-reason`.

## Frozen pages

A page in the manifest with `frozen: true` must look exactly like its approved screenshot in `gold/baselines/`. Any pixel difference (after noise filtering) is `diff.page.frozen-changed`, an error. A page that fails to load is `diff.page.broken`. Freeze only pages that are stable: no clock, no random data, no third-party widgets. Pages that are not frozen report differences as `diff.page.changed` for review.

## Coverage

The report's Coverage table lists, per layer, what is judged and what is not:

| Layer | Judged by |
|---|---|
| Acceptance examples | tests under `gold/tests/` |
| Standard rules | compiled checks |
| Components | `gold/unit/` |
| Pages | a11y scan + visual diff + baseline diff, at every viewport in `settings.capture.viewports` |
| Endpoints | API diff |
| Experiment variants | parity (`exp.parity-failed`) |

## The standard in simple words

| Pillar | Means |
|---|---|
| Intuitive | Every task on every page is specified and tested: labels, focus, states, feedback, recovery. |
| Responsive | At every viewport nothing overflows horizontally (`diff.page.horizontal-overflow`), nothing is clipped, every control is reachable. |
| Production-ready | No slop, no serious accessibility failure, no broken API, no regression from the approved baseline. |
| Enterprise-grade | Every change is traced to an approved rule or example and judged by a script that parks for a human when it cannot fix something. |

Next: [loop.md](loop.md) for the run loop, [scripts.md](scripts.md) for the commands.
