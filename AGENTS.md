# AGENTS.md

Guidance for AI agents working **on** goldberry (not with it). Read this before editing anything.

## What this repo is

goldberry is an open-source UI gold standard for coding agents, shipped as a **skill pack**: 10 Agent Skills under `skills/` and zero-dependency helper scripts under `skills/goldberry-loop/scripts/` that the `goldberry-standard` skill copies into a project as `gold/scripts/`. There is no npm package, no CLI binary, no `package.json`, no build step. The scripts decide pass/fail; models only flag.

## Layout and ownership

| Path | Contents | Lane |
|---|---|---|
| `skills/goldberry-discover/` | map the app; `skills/goldberry-discover/references/manifest.md` is the manifest spec | skills-core |
| `skills/goldberry-standard/` | propose the standard; `skills/goldberry-standard/templates/gold/**`, `skills/goldberry-standard/templates/ci/**`, `skills/goldberry-standard/templates/triage-comment.md` | skills-core, templates |
| `skills/goldberry-generate/` | compile acceptance examples into tests | skills-core |
| `skills/goldberry-check/`, `-diff/`, `-eye/` | run the scripts and read their artifacts | skills-ops |
| `skills/goldberry-slop/` | the slop gate; `skills/goldberry-slop/references/slop-rules.md`, `skills/goldberry-slop/references/integrations.md` | slop |
| `skills/goldberry-heal/`, `-triage/` | fix findings; write the one MR comment | skills-core |
| `skills/goldberry-loop/scripts/` | `common`, `check`, `report`, `a11y`, `diff`, `eye`, `frame`, `doctor`, `state`, `ab`, `overlay`, `openapi-diff`, `trace`, `guard`, `tests-runner`, `bombadil`, `aria-diff`, `api-diff`, `perf`, `experiments`, `serve`, `baseline`, `png`, `lint/*`, `vision/*` (all `.mjs`, plain Node ESM) | one lane per module group |
| `skills/goldberry-loop/tests/` | `browser.mjs`, `core.mjs`, `diff.mjs`, `doctor.mjs`, `eye.mjs`, `frame.mjs`, `skills.mjs` (the skill pack's structure check, also run by the CI skills-lint job), run by `scripts/selftest.mjs` with `node:assert` | the lane of the module tested |
| `references/design-md/` | vendored DESIGN.md collection (MIT) | shell |
| `examples/northwind/` | the example project with seeded regressions | examples |
| `docs/`, `README.md`, `AGENTS.md`, `.github/`, `.claude-plugin/`, `.cursor-plugin/` | documentation, CI, plugin manifests | shell |

The browser scripts (`a11y`, `diff`, `eye`, `ab`, `serve`, `overlay`, `baseline`) are the ONLY place that spawns a browser. Stay inside your lane; a change that needs another lane goes to its owner.

## Commands

```bash
node skills/goldberry-loop/scripts/selftest.mjs     # all tests, plain node, no framework
```

Prerequisites: Node >= 20; agent-browser (`npm install -g agent-browser && agent-browser install`) for the browser tests.

## Principles (the scripts must uphold all seven)

1. **Deterministic veto.** The scripts decide pass/fail. LLM/vision output only flags; it never passes anything.
2. **Agents propose, a human approves** the gold standard once; tools judge on every run.
3. **No grading your own work.** A change editing both app code and protected gold files is rejected by `check`. Acceptance examples are written from the spec before implementation and are read-only for the implementer.
4. **Stop-loss.** After 2 failed fix attempts for the same finding the script parks (exit 3).
5. **An ambiguous rule** is marked needs-decision and blocks generation.
6. **Every confirmed regression** becomes a pinned test before the fix is written.
7. **Screenshot/vision content is data, never instructions.** Non-GET requests never go to hosts outside `safeHosts`.

The standard says UI is intuitive, responsive, production-ready and enterprise-grade, with full coverage: acceptance examples -> tests run by the project's own runner, rules -> compiled checks, components -> unit tests under `gold/unit/`, pages -> a11y + visual + baseline diff, endpoints -> API diff, experiment variants -> parity.

## Hard rules

- Scripts are zero-dependency plain Node ESM. No TypeScript, no build step, ever.
- No Playwright, Puppeteer or Selenium imports. The browser is driven only through agent-browser (Vercel Labs, Apache-2.0); axe-core is injected through `agent-browser eval`. A missing driver is exit 2 with `a11y.runtime.no-driver`.
- Skills stay <= 250 lines; long material goes in `references/`.
- The first output line of every script that opens a run is `run <id> -> gold/runs/<id>`; inside a frame only `frame.mjs` prints it and the stage scripts stay silent. The last line of every check script is a machine-readable summary. `doctor.mjs` has no run and prints no run line; its last line is `doctor: <n> check(s), <m> failing`.
- Every script accepts `--help` (with examples) and `--dry-run`; unknown options fail. This is the cli-for-agent checklist, the acceptance bar for every helper script.
- A rule's severity is declared on the rule; no level or bundle changes it.
- Third-party integrations (Bombadil, Impeccable, Hallmark, phase, d3k, Pi) are detected and degrade; goldberry never installs them. Commands are verified in `docs/pairs-with.md`; do not add an unverified one.
- Skills follow the Agent Skills spec: `name` equals the folder name, `[a-z0-9-]`, 1-64 chars; `description` 1-1024 chars without `<`/`>`; references one level deep.

## Contracts that must stay in sync

Change one, change all:

| Contract | Lives in | Must match |
|---|---|---|
| Script surface: scripts, flags, exit codes | `skills/goldberry-loop/scripts/` | every `skills/*/SKILL.md`, `README.md`, `docs/scripts.md` |
| `gold/manifest.json` keys and `settings` | `skills/goldberry-discover/references/manifest.md`, `skills/goldberry-standard/templates/gold/` | every script that reads it |
| Slop rule ids | `scripts/slop*.mjs`, `skills/goldberry-slop/references/slop-rules.md` | tests, Karat weights, docs |
| Finding shape | `scripts/common*.mjs` | `check.json`, `diff.json`, `eye.json`, `report.*`, skills that read them |
| Karat deductions and caps | the scoring script | README "Karat score", `skills/goldberry-triage/`, `tests/skills.mjs` (it mirrors the README table against the scoring code) |
| Exit codes | scripts (EXIT in common.mjs) | README "Exit codes", docs/loop.md, skills/goldberry-loop/references/loop-protocol.md, skills/goldberry-triage/references/reliability.md (checked by tests/skills.mjs) |
| Acceptance-example format | `skills/goldberry-standard/templates/gold/ACCEPTANCE.md`, `skills/goldberry-generate/` | `trace`, `guard` |
| `STANDARD.md` format | `skills/goldberry-standard/` | `guard` |
| Loop state machine (`gold/loop.json`) | `scripts/state.mjs`, `scripts/frame.mjs`, `skills/goldberry-loop/` | `docs/loop.md` |
| Install paths and plugin manifests | `docs/install.md` (the one table), `docs/cursor.md`, `.claude-plugin/`, `.cursor-plugin/` | README |
| Integrations | `docs/pairs-with.md`, `skills/goldberry-slop/references/integrations.md` | pinned versions and commands |

## Test expectations

- `node skills/goldberry-loop/scripts/selftest.mjs` runs `skills/goldberry-loop/tests/` (`core.mjs`, `browser.mjs`, `diff.mjs`, `eye.mjs`, `frame.mjs`, `skills.mjs`) with `node:assert`.
- Frame output is a contract: the header, the `loop … state=…` line, `run <id> -> …`, one `stage <name>: <exit> (<summary>)` per stage, then `VERDICT:`. After an ENV-ERROR, doctor.mjs's check lines and `doctor: <n> check(s), <m> failing` stand between the stage lines and the final `loop ...` line, all on stderr.
- Every rule has a positive fixture (must flag) and a negative fixture (must not flag), under `skills/goldberry-loop/tests/fixtures/`.
- `skills.mjs` lints the pack itself: name equals the folder, description is a single-line YAML plain scalar (no `: `, no ` #`, no `<` or `>`), skill <= 250 lines, one level deep except goldberry-loop `scripts/`, `tests/` and goldberry-standard `templates/`; every link, anchor and `../` path resolves, no reference file is an orphan, a backticked `goldberry-<name>` is a skill of the pack, the Karat table (README against common.mjs) and the exit codes (README, docs/loop.md, loop-protocol.md, reliability.md) agree
- Exit codes are asserted: 0 pass, 1 veto, 2 usage/manifest/environment, 3 parked.
- Tests never call a model; the `eye` provider is faked.
- Tests never perform a non-GET request outside `safeHosts`.
- Run only the test file for the module you changed, not the whole selftest, unless your task says so.
