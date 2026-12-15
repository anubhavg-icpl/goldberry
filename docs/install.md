# Install

goldberry is a **skill pack**: installing it means adding its 10 skills to your harness. There is no npm package and nothing to install in your project for goldberry itself. This page holds the **one table** of skill directories per harness; if a path is wrong, fix it here only.

The `skills` CLI requires Node >= 22.20; pin a version with `@<tag|sha>`. Every directory below was written by `skills` CLI 1.11.0 (`npx -y skills add anubhavg-icpl/goldberry --skill 'goldberry-*' … -y`) in an empty git repository, with and without `-a <agent>`.

## Quickstart

```bash
npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -y        # .agents/skills/ plus a Claude Code symlink
```

Then ask your agent: **"run goldberry-discover"**.

## Prerequisites (for the helper scripts)

The `goldberry-standard` skill's setup step copies plain Node scripts into `gold/scripts/`. They need:

- Node >= 20. No `npm install`: the scripts have no dependencies.
- [agent-browser](https://github.com/vercel-labs/agent-browser): `npm install -g agent-browser && agent-browser install`. Override the binary with `GOLDBERRY_AGENT_BROWSER` or `settings.browser.binary` in `gold/manifest.json`. Without it, checks that need a page exit 2 with `a11y.runtime.no-driver`.
- Optional, only for `--eye`: a vision provider that a human installs and configures, Pi with a Z.ai key (`npm i -g --ignore-scripts @earendil-works/pi-coding-agent`) or the Claude CLI (`eye.mjs --provider claude`). Without one the frame exits 2 (environment error) and writes no report; goldberry never installs it.
- The project's own test runners (Playwright, Vitest or whatever it uses) for `gold/tests/` and `gold/unit/`.

## Ways to install the skills

| Way | Command | Harnesses |
|---|---|---|
| `skills` CLI (vercel-labs), all at once | `npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -y` | writes `.agents/skills/` and a `.claude/skills/` symlink |
| `skills` CLI, one harness | `npx skills add anubhavg-icpl/goldberry --skill 'goldberry-*' -a <agent> -y` | one, see the table below |
| Claude Code plugin | `claude plugin marketplace add anubhavg-icpl/goldberry`, then `claude plugin install goldberry@goldberry` | Claude Code |
| Cursor plugin marketplace | see [cursor.md](cursor.md) | Cursor |
| Copy | copy `skills/goldberry-*` into the harness's skill directory | any |

## Skill directories per harness

Project directories only (the global `-g` form was not run). Without `-a` every row is the same: real copies in `.agents/skills/<name>/` and, for Claude Code only, a symlink `.claude/skills/<name>` -> `../../.agents/skills/<name>`; a `skills-lock.json` is written next to them.

| Harness | With `-a <agent>`: where the real copies land | Agent name for `skills add -a` |
|---|---|---|
| Claude Code | `.claude/skills/<name>/` | `claude-code` |
| Codex CLI | `.agents/skills/<name>/` | `codex` |
| Cursor | `.agents/skills/<name>/` | `cursor` |
| Pi | `.agents/skills/<name>/` | `pi` |
| Gemini CLI | `.agents/skills/<name>/` | `gemini-cli` |
| GitHub Copilot | `.agents/skills/<name>/` | `github-copilot` |
| OpenCode | `.agents/skills/<name>/` | `opencode` |
| Cline | `.agents/skills/<name>/` | `cline` |
| Windsurf | `.windsurf/skills/<name>/` | `windsurf` |
| Amp | `.agents/skills/<name>/` | `amp` |
| Kiro | `.kiro/skills/<name>/` | `kiro-cli` |

To pin a version: `npx skills add anubhavg-icpl/goldberry@<sha> --skill 'goldberry-*' -a <agent> -y`. `npx skills` discovers `skills/<name>/SKILL.md` up to three levels deep, so this repository's layout installs as is; `npx skills check` can gate a CI.

## The 10 skills

`goldberry-discover`, `goldberry-standard`, `goldberry-generate`, `goldberry-check`, `goldberry-diff`, `goldberry-eye`, `goldberry-slop`, `goldberry-heal`, `goldberry-triage`, `goldberry-loop`. Each is a directory with a `SKILL.md` (name and description in front matter) and a `references/` folder for long material. Copy the whole directory; the skills link to each other.

## What setup does in your project

There is no `init` command. When the agent runs `goldberry-standard`, its setup step:

1. Copies `skills/goldberry-standard/templates/gold/**` to `gold/` (manifest, `STANDARD.md`, `ACCEPTANCE.md`, test scaffolds).
2. Copies `skills/goldberry-loop/scripts/*.mjs` to `gold/scripts/`.
3. Copies a CI workflow from `skills/goldberry-standard/templates/ci/` (`github-actions.yml`, `gitlab-ci.yml`).
4. Adds `gold/runs/`, `gold/worktrees/`, `gold/state.json`, `gold/loop.json`, `gold/auth/` to `.gitignore`.

Settings live in `gold/manifest.json` under `"settings"`: [scripts.md](scripts.md).

## Plugin manifests

The repository ships `.claude-plugin/marketplace.json` (Claude Code) and `.cursor-plugin/plugin.json` (Cursor). Claude Code's file uses the conventional shape:

Claude Code needs both files: the marketplace (name, `owner { name }`, `plugins[]` with `name`, `source: "./"`, `description`, `skills[]`) and a `plugin.json` whose `name` equals the plugin entry name. Validate with `claude plugin validate .`.

The Cursor manifest (`.cursor-plugin/plugin.json`) and its install paths are in [cursor.md](cursor.md).

Each skill follows the Agent Skills spec: `name` is 1-64 characters `[a-z0-9-]` and equals the folder name, `description` is 1-1024 characters without `<` or `>`, references live one level deep. Ours are capped at 250 lines.

## CI

The CI template runs the frame on every pull request and posts one triage comment with the Karat score. Pointers to the templates: [pipeline.md](pipeline.md#ci-wiring).
