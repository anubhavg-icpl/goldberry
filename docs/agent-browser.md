# agent-browser in goldberry

goldberry drives the browser only through [agent-browser](https://github.com/vercel-labs/agent-browser) (Vercel Labs, Apache-2.0): "Browser automation for AI agents". It is a native Rust CLI that an agent uses directly and that goldberry's scripts spawn (the browser scripts under `skills/goldberry-loop/scripts/`, copied to `gold/scripts/`). There is no Playwright, Puppeteer or Selenium in goldberry.

Why one tool: the agent explores the app with the same driver the checks use, so "what the agent saw" and "what the CLI judged" cannot diverge.

## Install

```bash
npm install -g agent-browser && agent-browser install   # npx skills add vercel-labs/agent-browser                # the agent's skill for the tool
agent-browser skills get core
```

- Node >= 20.
- Override the binary with the environment variable `GOLDBERRY_AGENT_BROWSER` or `settings.browser.binary` in `gold/manifest.json`.
- If the driver is missing or cannot start, checks that need a page exit 2 with the finding `a11y.runtime.no-driver`. The error carries the install hint.

## How goldberry uses it

| Step | Uses agent-browser for |
|---|---|
| `check.mjs` (a11y) | `open` the page, `eval` to inject axe-core and read the result |
| `diff.mjs` (pages) | `open`, `screenshot` at each viewport, `state` and `session` to reuse a signed-in session, `eval` for measurements (overflow, performance timings) |
| `eye.mjs` | `screenshot` for crops, `eval` and `snapshot` for the DOM extract that cross-checks the model |
| `trace`, `guard`, `openapi`, `slop`, `bombadil` | no browser |

Agents exploring the app use `snapshot -i` to get interactive elements with refs, then `click @e1`, `find role button --name Save` and so on. Exploration is discovery; the verdict comes from the CLI.

## Sessions, state and SSO

- Signed-in pages are visited through **state files** kept under `gold/auth/` (gitignored). Roles in `gold/manifest.json` point at them.
- To create a state file behind SSO, attach agent-browser to a browser you log into by hand with **`--cdp`**, then save the state.
- One **session** per role and viewport is reused across the pages of a run.

## Command reference

The verified command cheat sheet is being finalised; this table will be filled from it line by line.

| Command | Used by goldberry | Purpose |
|---|---|---|
| `open <url>` | yes | Navigate |
| `eval <js>` | yes | Run JavaScript in the page |
| `snapshot` | yes | Accessibility tree / DOM extract |
| `screenshot` | yes | Page capture for diff and eye |
| `state` | yes | Save and load signed-in state |
| `session` | yes | Reuse a browser session |
| `--cdp` | yes | Attach to a running browser (SSO login) |
| `snapshot -i` | agents | Interactive elements with refs |
| `find role <role> [--name <name>]` | agents | Locate by accessibility role |
| `click @<ref>` | agents | Click a referenced element |

Everything else (`diff`, `a11y`, `vitals`, `console`, `errors`) exists in agent-browser itself; goldberry computes its own so the verdict stays in one place.
