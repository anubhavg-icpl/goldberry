# Cursor

goldberry ships a Cursor plugin manifest at `.cursor-plugin/plugin.json` (name `goldberry`, skills in `./skills/`). A plugin that ships skills never auto-merges into `cursor/plugins`, so it is installed from this repository.

## Install

| Path | Steps |
|---|---|
| Local (no marketplace) | `git clone https://github.com/anubhavg-icpl/goldberry ~/.cursor/plugins/local/goldberry`, then reload the window. Symlinks are skipped unless they resolve inside that folder; admins can disable local imports. |
| Team marketplace (Teams: 1, Enterprise: unlimited) | Dashboard → Plugins & MCPs → New marketplace → Import from a repository → `https://github.com/anubhavg-icpl/goldberry`, then "Add plugins from a repository". |
| Official marketplace | Manual review. Submit at <https://cursor.com/marketplace/publish>. Once listed, users run `/add-plugin goldberry`. |

`/add-plugin <owner>/<repo>` and `/add-plugin <url>` are **not** verified forms; do not rely on them.

After install, ask the agent: **"run goldberry-discover"**. The skills find their own files relative to `SKILL.md`, so the helper scripts work from wherever the plugin lives.

## Submitting to `cursor/plugins`

A pull request to [cursor/plugins](https://github.com/cursor/plugins) is merged without a reviewer only when all of these hold:

- The PR only adds files inside one new `third_party/<name>/`, appends exactly one `plugins[]` entry without reformatting anything else, and adds one README table row. Nothing is edited or removed.
- Only these files are shipped: `.cursor-plugin/plugin.json`, `mcp.json`, `README.md`, `CHANGELOG.md`, `LICENSE`, `assets/*.{png,svg,jpg,jpeg,webp}`. No symlinks, no executables.
- The manifest declares none of `hooks`, `commands`, `agents`, `skills`, `rules`, and no such folders are shipped.
- Every MCP server is a fixed `https://` URL, never a local command.
- The README row equals the marketplace entry's description; the entry has only `name`, `source`, `description`, `minClientVersions`; `source` is `third_party/<name>`; the name is not already listed.
- The "Validate plugins" workflow and the review bot's commit status both pass.

**goldberry ships skills, so it always needs a human review.** Expect the submission to be reviewed by a person.

## Manifest schema

`.cursor-plugin/plugin.json` allows only these keys: `name` (required, `^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$`, equal to the marketplace entry name), `displayName`, `description`, `version`, `minClientVersions`, `author { name, email? }`, `publisher`, `homepage`, `repository`, `license`, `logo`, `keywords`, `category`, `tags`, `commands`, `agents`, `skills`, `rules`, `hooks`, `variables`, `mcpServers`. goldberry uses `name`, `displayName`, `description`, `version`, `author`, `license`, `homepage`, `repository`, `keywords`, `category`, `skills`.

## Claude Code

Claude Code needs both `.claude-plugin/marketplace.json` and `.claude-plugin/plugin.json` (whose `name` equals the plugin entry name). Both ship in this repository.

```bash
claude plugin marketplace add anubhavg-icpl/goldberry
claude plugin install goldberry@goldberry
claude plugin validate .
```

Other harnesses: [install.md](install.md).
