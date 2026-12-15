# Contributing

Thanks for helping build goldberry. This page is the short version of what you need to land a change.

## Dev setup

There is nothing to build. You need:

- Node >= 20
- [agent-browser](https://github.com/vercel-labs/agent-browser): `npm install -g agent-browser && agent-browser install --with-deps` (the scripts' only browser driver)

There is no `package.json`, no TypeScript, no bundler and no `npm install` step. Tests are plain files run with `node:assert`.

```bash
node skills/goldberry-loop/scripts/selftest.mjs     # every skills/goldberry-loop/tests/*.mjs
```

CI runs the selftest and the SKILL.md lint on every push.

## Lane ownership

Work lands in lanes. Stay inside yours; ask the owner of another lane (or open an issue) before touching it.

| Lane | Paths |
|---|---|
| shell | `README.md`, `LICENSE`, `CONTRIBUTING.md`, `.gitignore`, `.github/**`, `.claude-plugin/**`, `.cursor-plugin/**`, `AGENTS.md`, `docs/**`, `references/design-md/**` |
| skills-core | `skills/goldberry-{discover,standard,generate,heal,triage}/**` |
| skills-ops | `skills/goldberry-{check,diff,eye}/**` |
| loop | `skills/goldberry-loop/` skills; scripts `frame`, `state`, `common`, `check`, `report`, `serve`, `baseline`, `png`, `overlay`, `doctor`; tests `core.mjs`, `frame.mjs` |
| browser | scripts `a11y`, `perf`, `baseline`: the ONLY scripts that spawn a browser; tests `browser.mjs` |
| diff | scripts `diff`, `aria-diff`, `api-diff`, `openapi-diff`, `ab`, `experiments`; tests `diff.mjs` |
| eye | scripts `eye`, `vision/*`; tests `eye.mjs` |
| slop | `skills/goldberry-slop/**`, scripts `lint/*`, `trace`; fixtures in `skills/goldberry-loop/tests/fixtures/` |
| rules | scripts `guard`, `tests-runner`, `bombadil` |
| examples | `examples/northwind/**` |
| templates | `skills/goldberry-standard/templates/**` |

Scripts are `skills/goldberry-loop/scripts/<module>.mjs` (plain Node ESM). Tests are `skills/goldberry-loop/tests/{core,browser,diff,eye,frame,doctor,skills}.mjs`, run by `scripts/selftest.mjs`; put a module's tests in the file of its lane.

## Rules

- **Scripts are zero-dependency plain Node ESM.** Node built-ins only. No TypeScript and no build step, ever.
- **Deterministic-only scripts.** No LLM calls except the `eye` provider under `scripts/vision/`. Nothing a model says may change an exit code.
- **Every rule has a positive and a negative fixture in `tests/`.** A slop rule that flags gradient heroes needs one fixture that must be flagged and one that must not.
- **No Playwright, Puppeteer or Selenium imports.** The browser is driven only through agent-browser, from the browser lane's scripts.
- **Skills stay at or under 250 lines.** Long material goes in `references/` next to `SKILL.md`. CI fails otherwise.
- **No third-party code without a licence and attribution.** Put the licence text next to the vendored files and name the source and commit in a README.
- **Exit codes are a contract.** 0 pass, 1 veto, 2 environment, 3 parked. Do not add codes.
- **Flags and settings are documented with the code.** Change `docs/scripts.md` in the same PR.

## Commits and pull requests

- One logical change per commit; subject in the imperative, under 72 characters.
- A PR describes the behaviour change, lists the tests that prove it and ticks every item in the PR template.
- A new rule ships with: the rule, a positive fixture, a negative fixture, a line in the docs and its Karat weight.
- A confirmed regression gets a pinned test **before** the fix (P6); put both in the same PR.
