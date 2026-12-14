# Pairs with

goldberry is the standard and the judge. These external skills and plugins are optional complements: goldberry detects them and degrades when they are absent, and never installs anything for the user. Commands below are verified; "Cursor plugin" means `/add-plugin <name>` once it is listed.

## Verified integrations

| Tool | What it adds | goldberry skill | Install or command |
|---|---|---|---|
| agent-browser (Vercel Labs, Apache-2.0) | The only browser driver, for the agent and the scripts | all browser steps | `npm install -g agent-browser && agent-browser install`; `npx skills add vercel-labs/agent-browser` |
| Bombadil (MIT) | Property-based UI tests; exit 2 = violations | `goldberry-check`, `full` level | `npm i -D @antithesishq/bombadil@0.8.1`, then `bombadil browser test --headless --time-limit 5m --exit-on-violation --output-path gold/runs/<id>/bombadil.bin --output-path-overwrite <url> gold/properties.ts` |
| Impeccable (Apache-2.0) | Deterministic design lint, 63 rules, `--json`, exit 0/2/1 | `goldberry-slop` | `npx impeccable@4.13.14 detect <paths> --json`; skill: `npx skills add pbakaus/impeccable@f62fb69 --skill impeccable -y` |
| Hallmark (MIT) | `sloplint` over a directory | `goldberry-slop` | `npx skills add nutlope/hallmark@04977e1 -g`, then `node <skill>/scripts/sloplint.mjs <dir> --json` |
| unslop (CC-BY-4.0) | Anti-slop patterns; link with attribution, never copy | `goldberry-slop` | `npx skills add heydamir/unslop` |
| Vercel web-design-guidelines (MIT) | LLM design review | `goldberry-standard` | `npx skills add vercel-labs/agent-skills@18e8440 --skill web-design-guidelines -y` |
| Anthropic frontend-design | Frontend design guidance | `goldberry-standard` | `npx skills add anthropics/skills@c82f95b --skill frontend-design -y` |
| ui-ux-pro-max (MIT) | Deterministic BM25 search over colour and font data | `goldberry-standard` | `npx skills add nextlevelbuilder/ui-ux-pro-max-skill@dc79809 --skill ui-ux-pro-max -y`; `python3 <dir>/scripts/search.py "<query>" --domain color --json` |
| hendurhance/ui-ux (CC0) | A reading list on UI; link only, never vendor | `goldberry-standard` | link to the repository; do not copy its book mirrors |
| phase (vercel-labs, MIT, Alpha) | Deterministic runtime-performance source scan with a committed baseline | `goldberry-check`, optional `phase` check | `npx skills add vercel-labs/phase --skill phase`; `node <phase skill>/scripts/scan.mjs --json --baseline phase-baseline.json --diff <ref> <paths>` |
| dev3000 / d3k (vercel-labs, MIT, pre-1.0) | Evidence timeline and capture/compare for manual triage | optional evidence only | `pnpm dlx skills add vercel-labs/dev3000 --skill d3k`; `events --level error --json` when the project already runs under d3k |
| Playwright | The project's own assertion runner for `gold/tests/` | `goldberry-generate` | `npm i -D @playwright/test@1.66.0`; `npx playwright init-agents --loop=<claude|codex|copilot|opencode|vscode>` |
| Pi + GLM vision | The default `eye` provider | `goldberry-eye` | `npm i -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0`; `pi -p --no-session --tools read --model zai/glm-5.4 @region.png "<prompt>"` (env `ZAI_API_KEY`) |
| oasdiff | Not called by the scripts; optional manual cross-check | `goldberry-diff` | `go install github.com/oasdiff/oasdiff@latest`; `oasdiff breaking --fail-on ERR --format json a b` |

## Cursor plugins

| Tool | What it adds | goldberry skill | Install |
|---|---|---|---|
| ralph-loop | Harness-level re-prompt loop (Cursor only; completion is self-declared, no stop-loss) | `goldberry-loop`, optional engine | `/add-plugin ralph-loop` |
| pstack | Overnight contract, `verify-this` verdict vocabulary, visual-parity baseline rules, `/unslop` patterns | `goldberry-loop`, `goldberry-eye`, `goldberry-slop` | `/add-plugin pstack` |
| advisor | A second opinion before a change is declared done | optional for Cursor users | `/add-plugin advisor` |
| thermos | Diff-scoped bug and security audit, two reviewers, over-reporting rules | `goldberry-triage` | `/add-plugin thermos`, then the `thermos` skill |
| dyl-stack | `/dyl-review` comment format, `/dyl-ready-pr` capped re-review, visual judge | `goldberry-triage`, `goldberry-heal`, `goldberry-eye` | `/add-plugin dyl-stack` |
| cursor-team-kit | `deslop` pattern lists, `verify-this` | `goldberry-slop`, `goldberry-eye` | `/add-plugin cursor-team-kit` |
| orchestrate | Planner/worker/verifier handoffs (Cursor cloud only; plugin skipped, techniques adopted) | `goldberry-check` | `/add-plugin orchestrate` |
| agent-compatibility | Repo-readiness scan for agent-driven development | `goldberry-discover`, optional | `npx -y agent-compatibility@latest --json .` |
| contextqa | Generates tests from requirements and OpenAPI (metered; never a default) | `goldberry-generate`, optional | `/add-plugin contextqa` |
| statsig, mixpanel | Experiment results and feature flags (mixpanel experiment tools are beta) | experiments, optional result sources | `/add-plugin statsig`, `/add-plugin mixpanel` |
| cli-for-agent | Rules for agent-driveable CLIs; adopted as the scripts' acceptance checklist | helper scripts | `/add-plugin cli-for-agent` |
| create-plugin | Plugin quality gates | packaging | `/add-plugin create-plugin` |
| grok-voice | Log-driven fix loop (skill text only) | `goldberry-heal` | none |
| continual-learning | Capped per-project design memory | `goldberry-standard` | `/add-plugin continual-learning` |
| sleek, hexby, quantum-metric, pr-review-canvas | Produce designs or need a Canvas; enforce nothing | skipped | |

## Techniques adopted from

All from MIT-licensed work in [cursor/plugins](https://github.com/cursor/plugins); the mechanisms were rewritten in our own skills:

- **ralph-loop**: the completion-promise tag and the iteration header `[iteration N. To complete: … Stop-loss: …]`. In goldberry the frame output gates the tag, not the agent's word.
- **orchestrate**: the verifier handoff, the verdict enum, the execution log (every command and its outcome), and the failure-mode classifier with a retry policy.
- **thermos**: diff-only scope, intended breakage, over-reporting and priority rules; an independent audit before reading existing comments.
- **dyl-stack**: the paste-ready review block (mark on line one, few sentences, capped bullets, no praise), the visual judge with a blocking row and an `INCONCLUSIVE` verdict, and the capped re-review.
- **pstack**: the overnight contract, Claim / Evidence / Reasoning per finding, and the baseline anti-tamper clauses.
- **grok-voice**: the symptom → signature → fix table, one change per re-test.
- **cli-for-agent**: all 11 rules as the acceptance checklist for every helper script.
- **vercel-labs/phase**: reduced motion, pausing loops off-screen, `content-visibility` and no per-frame state as attributed source for the production-ready and motion rules (source material, not vendored).
- **vercel-labs/dev3000**: the evidence contract (record a start marker, detect gaps, never claim complete evidence across one).
