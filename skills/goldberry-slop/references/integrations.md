# Third-party tools and pairing matrix

None of these tools has veto power: their output is a review item for a human (P1). Facts verified 2026-12-14 and 2026-12-15 against the repositories named; pins are the versions checked. Anything marked `[unverified]` must not be relied on until verified.

Before running any third-party skill: vendor it at a pinned commit, read its `SKILL.md` and every script it ships, and refuse anything that asks for network calls, file exfiltration, or config changes unrelated to design review. `npx skills add <owner>/<repo>@<tag|sha> --skill '<glob>' -a <agent> -y` pins a skill (Node >= 22.20; it only walks known skill containers such as `skills/`, `.agents/skills/`, `.claude/skills/`).

## Impeccable — deterministic slop gate + LLM critique

- **What it checks:** 63 rules: 31 slop (`gradient-text`, `ai-color-palette`, `dark-glow`, `marquee`, `bounce-easing`, `radial-halo`, `overused-font`, `nested-cards`, `marketing-buzzword`, `skipped-heading`, …) and 32 quality (contrast, tiny text, broken image, script error, …). Severity per rule: 45 `warning`, 2 `error` (`script-error`, `content-hidden-at-rest`), 16 `advisory`.
- **Deterministic vs LLM:** `detect` is deterministic (no LLM, no API key); `critique` / `audit` are LLM reviews. `/polish`, `/distill`, `/clarify` are free skill references (LLM).
- **Install:** `npx -y skills add pbakaus/impeccable@f62fb69834780a3794a15656a1121ed51e915c05 --skill impeccable -a codex -y` (1 skill; or `npx impeccable install`).
- **Invocation:** `npx impeccable@4.13.16 detect <changed files> --json` (also `<file|dir|url>`, `--changed`, `--scope type,layout`, `--viewport WxH` for URLs) — exit 0 clean, 2 findings, 1 target not scannable. JSON is an array of `{antipattern, name, description, severity, category, file, line, snippet}`; `detect --list-rules` prints the catalog (`--quiet` ids only, `--json` with severity and category). LLM passes: `/impeccable critique <target>`, `/impeccable audit <target>`.
- **CI:** `--sarif` writes a SARIF 2.1.0 log to stdout (for code scanning; a clean scan still writes one); `--github` writes Actions annotations (`::warning file=…,line=…,title=…`). Neither with `--json` or with each other; both keep the exit code.
- **Advisory tier:** advisory findings sit in the same array and never change the exit code (a file whose only finding is `bounce-easing:advisory` exits 0); `--no-advisory` drops them.
- **`--fix`:** a dry run by default: a unified diff and `dryRun: true`, the file byte-identical. Only `--fix --write` rewrites, and only for a few rules (`dark-glow`, `gradient-text`, …); `--write` without `--fix` is an error. Report only: never pass `--write` on an MR under review.
- **Wiring check:** `detect --before <page>.html` records the wiring of each local `.html` file (links, forms, fields, buttons, handlers, ids, label targets) under `.impeccable/wiring/`; `detect --kept <page>.html` after a redesign exits 1 and names each item that went missing (2 when no inventory exists, 0 when all is kept). Static `.html` only; the Impeccable equivalent of Hallmark's `--before` / `--kept`.
- **Context files:** `PRODUCT.md`, `DESIGN.md`, `.impeccable/config.json`. There is no `.impeccable.md`.
- **License:** Apache-2.0 (NOTICE: MIT-derived platform references, OFL fonts). **Pin:** npm `impeccable` 4.13.16 (the `latest` tag on 2026-12-15), commit `f62fb69` for the skill.
- **Versions:** the rule set is identical, 63 ids, from 4.13.14 through 4.13.16; 4.13.17 (npm `beta` at check time) lists the same 63.
- **Pro:** Loop, Journeys, Artifacts and the extra Detector rules are a paid plan whose rules are not in the open repository; goldberry never relies on them and never counts them.
- **Caveats:** source files (JSX/TSX) get pattern rules only; rendered rules (contrast, tiny text) need a URL. `impeccable live` targets a local dev page or a static HTML file, never production, and goldberry does not use it.
- **Adopted:** four rule mirrors in goldberry-slop, mechanism only: `slop.ai-palette` (from `ai-color-palette`), `slop.marquee`, `slop.bounce-easing`, `slop.radial-halo` (a sibling of `slop.glow`).

## Hallmark — deterministic `sloplint`

- **What it checks:** "Floor" gates (never waivable: tokens only, no `transition: all`, focus-visible, no purple->blue gradient, no emoji icons, …) and "Reflex" gates (waivable on the record).
- **Deterministic vs LLM:** `sloplint.mjs` is deterministic and free-standing (zero deps, Node 18+); `/hallmark redesign|audit` are LLM.
- **Install:** `npx skills add nutlope/hallmark@04977e1 -g`.
- **Invocation:** `node <skill-dir>/scripts/sloplint.mjs <file-or-dir> [--json] [--render --url http://localhost:<port>] [--tier floor] [--before | --kept]`; grades FAIL / REFLEX / WAIVED / WARN.
- **License:** MIT. **Pin:** v2.0.0, commit `04977e1`.
- **Caveats:** gates 20 (Hallmark stamp) and 48 (literal colour/font outside a token block) assume Hallmark-built pages and fail third-party code — filter them unless goldberry generated the page.

## unslop — LLM design workflow

- **What it checks:** heavy/light/no slop classification against `references/signs.md`, then nine passes (Spacing, Color, Icons, Copy, Type, Layout, Details, Visuals, Motion).
- **Deterministic vs LLM:** LLM judgment workflow, not a linter.
- **Install:** `claude plugin install unslop --marketplace heydamir/unslop`, or `npx skills add heydamir/unslop`.
- **Invocation:** load the skill, then ask for an audit of the changed pages; it stops for approval of a "Direction" before any edit.
- **License:** CC-BY-4.0 (attribution required) — link and call, do not copy its text into goldberry files. **Pin:** commit `896748a`.
- **Caveats:** it wants to rewrite the interface; use only its audit, never its edits, on an MR under review.

## Vercel web-design-guidelines — LLM review of source

- **What it checks:** Accessibility, focus states, forms, animation, typography, content handling, performance, navigation and state, touch, dark mode, i18n, anti-patterns — as a `file:line` list.
- **Deterministic vs LLM:** LLM judgment; no rules engine, no network fetch.
- **Install:** `npx skills add vercel-labs/agent-skills@18e8440 --skill web-design-guidelines -y`.
- **Invocation:** load the skill, then "review the changed files against the web-design-guidelines".
- **License:** MIT. **Pin:** v1.1.0 (upstream `web-interface-guidelines` @ `434b7f9`).

## ui-ux-pro-max — deterministic design data (palettes, font pairings)

- **What it checks:** nothing; it is a searchable database — 89 styles, 194 palettes with full semantic token rows, 74 font pairings (plus 1,934 Google fonts with licences), 141 UX guidelines.
- **Deterministic vs LLM:** deterministic retrieval (BM25 over CSV, no model call).
- **Install:** `npx skills add nextlevelbuilder/ui-ux-pro-max-skill@dc79809 --skill ui-ux-pro-max -y`; or vendor `src/ui-ux-pro-max/` at the pin and call the scripts directly (Python 3).
- **Invocation:** `python3 <vendored>/scripts/search.py "fintech dashboard" --domain color --json`; `--domain typography`; `--design-system -p "<name>" --persist --tokens css`.
- **License:** MIT. **Pin:** skill 2.15.0, commit `dc79809`.
- **Caveats:** its SKILL.md says "min 44x44px" touch targets — the normative web value is WCAG 2.5.8 (24x24 CSS px); do not copy that number into checks. Filter palettes through the slop rules (`ai-color-palette`) before using them.

## hendurhance/ui-ux — link only

A CC0 reading curriculum (README with ~646 links), no skill, scripts or data (`npx skills add hendurhance/ui-ux --list` finds nothing). Some rows link to mirrored copies of paid books: never vendor, never link the mirrors. At most one "learn more" pointer in STANDARD.md.

## agent-browser — the shared browser tool

- **What:** agent-native browser CLI (Vercel Labs) used by the agent to inspect and drive the UI, and the only driver goldberry's scripts use for a11y and diff.
- **Install:** `npm install -g agent-browser && agent-browser install` (>= 0.44.0, 0.45.0 tested; the npm launcher needs Node >= 22; `GOLDBERRY_AGENT_BROWSER` or `settings.browser.binary` overrides the binary; root with a system Chrome needs `--args "--no-sandbox"`). **Skill:** `npx skills add vercel-labs/agent-browser`, `agent-browser skills get core`. **License:** Apache-2.0.
- **Invocation (run against 0.45.0 on 2026-12-14):** `agent-browser open <url>` (waits for load, no HTTP status), `snapshot -i` (interactive tree with `ref=eN`), `click @e1`, `find role button click --name "Submit"`, `wait --text "<t>"` / `wait <css> --state visible` / `wait --load networkidle`, `screenshot <path> [--full]` (path is positional), `diff snapshot [-i]`, `a11y [url] --json` (vendored axe-core 4.12.1, exit 0 even with violations), `vitals [url] --json`, `console`, `errors`, `network requests --json`, `eval "<js>"` / `eval --stdin`, `state save|load <file>`, `session list`, `--cdp <port|url>`, `set viewport <w> <h> 1`, `--json`, `--session <name>`. Not present: `highlight`, `inspect`, a global `--timeout`. Full cheat sheet: `docs/agent-browser.md` at the repo root.

## Anthropic frontend-design — LLM design direction

`npx skills add anthropics/skills@c82f95b --skill frontend-design -y`. A design-authoring skill (the origin of Impeccable); it proposes, it enforces nothing. Pair for generation only.

## Bombadil (Antithesis) — property-based exploration

- **Install:** `npm i -D @antithesishq/bombadil@0.8.1` (MIT). Never the unscoped `bombadil` (an unrelated game engine). Binaries for linux-x64, linux-arm64 and Apple Silicon only; no seed flag.
- **Invocation (what the `bombadil` stage runs):** `bombadil browser test --headless --time-limit 5m --exit-on-violation --output-path gold/runs/<id>/bombadil.bin --output-path-overwrite <url> gold/properties.ts` — it runs forever without `--time-limit`. Exit 0 ok / 2 violations / 1 error.
- **Reading a trace:** the trace is binary; `bombadil trace <file> --json` prints one JSON object per state.
- **Findings:** `bombadil.not-installed` (error when enabled; hint: the install line), `bombadil.unsupported-platform` (skipped with reason: Windows / Intel mac), `bombadil.violations` (error, exit 2), `bombadil.failed` (error, other non-zero exit). The check runs `bombadil browser test --headless --time-limit <settings.bombadil.timeLimit> --exit-on-violation --output-path <runDir>/bombadil.bin --output-path-overwrite <url> <settings.bombadil.spec>` with settings `bombadil: { enabled, timeLimit: "5m", spec: "gold/properties.ts", args: [] }`.

## Vision providers

- **Pi CLI:** `npm i -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0` (MIT, Node >= 22.19). Images are `@path` arguments (no `--image` flag); key env `ZAI_API_KEY`; no JSON flag, so JSON is requested in the prompt and stdout is parsed.
- **GLM vision:** default `--model zai/glm-5.4`; cost option `zai/glm-5.3-flash`. `glm-4.6v` is NOT in the Coding-Plan catalog (pay-as-you-go endpoint only).
- **Deterministic call:** `pi -p --no-session --no-extensions --no-mcp --no-context-files --tools read --model zai/glm-5.4 @region.png "<prompt; answer as JSON>"`.
- **Second opinion:** `claude -p "<prompt> /abs/path.png"`. **Optional alternative:** Z.ai Vision MCP `@z_ai/mcp-server` (tool `ui_diff_check`).

## Feature-flag vendors and experiment overrides

Only three vendors have a documented **client-side** override usable from a browser test; the rest do not, and Playwright has no official feature-flag integration. The gold standard therefore requires an app-side, test-only override — the manifest mechanism `?gbxp=<flag>:<variant>` plus the optional header, disabled in production and allowed only on staging/dev hosts. Vendor overrides are optional shortcuts, never the mechanism the standard depends on.

| Vendor | Verified override | Use |
|---|---|---|
| PostHog | `posthog.featureFlags.overrideFeatureFlags()` (web SDK only) | optional shortcut |
| Statsig | `LocalOverrideAdapter` / `overrideGate` from `@statsig/js-local-overrides` | optional shortcut |
| Optimizely | `user.setForcedDecision({flagKey}, {variationKey})` | optional shortcut |
| LaunchDarkly | server-side SDK overrides or `ldcli dev-server` only | app-side `gbxp` override |
| GrowthBook | `setForcedVariations(...)` in source; URL/localStorage strings unverified | app-side `gbxp` override |
| Unleash, Flipt, Flagsmith | no verified client override | app-side `gbxp` override |

Experiment **results** (not parity) may be read after parity passes from optional analytics plugins: Cursor `/add-plugin statsig` (remote MCP; tool names are not published — discover at runtime with `discover_tools`) and `/add-plugin mixpanel` (experiment and flag tools are beta; no cohort targeting over MCP). Neither is a gate.

## Cursor plugins (optional pairings)

Install with `/add-plugin <name>` (Cursor's official marketplace; all Cursor-authored plugins below are MIT). `npx -y agent-compatibility@latest --json .` scores a repo's readiness for agent workflows.

| Plugin | Verified invocation | For goldberry |
|---|---|---|
| ralph-loop | `Start a ralph loop: "<prompt>" --max-iterations N --completion-promise "GOLD COMPLETE"` | optional loop engine around `frame.mjs`; completion is self-declared there, so `gold/loop.json` stays the only source of truth |
| orchestrate | `/orchestrate <goal>` (needs `bun`, `CURSOR_API_KEY`; Cursor cloud only) | skip the plugin; its verifier handoff format is adopted by `goldberry-check` |
| thermos | `thermos` skill: two parallel diff-scoped reviews | code-side complement to `goldberry-triage`; comments only; `diff.devex-config-touched` adopted from `thermo-nuclear-code-quality-review` |
| dyl-stack | `/add-plugin pstack`, `/add-plugin cursor-team-kit`, `/add-plugin thermos`, `/add-plugin dyl-stack`; `/dyl-review <pr>`, `/dyl-ready-pr` | comment format and capped re-review adopted by triage and heal |
| pstack | `/add-plugin pstack` | `verify-this` evidence shape adopted by triage; `doctor.mjs` and `app.ready` adopted from `create-verification-skill` |
| advisor | `/add-plugin advisor`; `/advisor ask <q>` | optional Cursor-only second opinion; our vision review plays that role |
| cursor-team-kit | `/add-plugin cursor-team-kit`; `npx -y skills add cursor/plugins@4d99b0d5c119e2fed3ae9bc64f5430d3653328a1 --skill deslop -a codex -y` | `loop-on-ci` rules adopted by triage; the `deslop` code patterns are adopted as the `fixer` check (`fix.symptom-pattern`, `fix.narrative-comment`, `fix.deep-nesting`), not as slop rules |
| agent-compatibility | `/add-plugin agent-compatibility`; `npx -y agent-compatibility@latest --json .` | lane D1 (discover); scoring discipline adopted (exact Karat) |
| cli-for-agent | `/add-plugin cli-for-agent` | acceptance checklist for the helper scripts |
| create-plugin | `/add-plugin create-plugin` | packaging gates |
| contextqa | `/add-plugin contextqa` (hosted MCP, metered, no sandbox) | optional test-generation hand-off; never a default |
| statsig, mixpanel | `/add-plugin statsig`, `/add-plugin mixpanel` | experiment result sources |
| playwright (Cursor's) | `npx -y @playwright/mcp@latest` | fallback browser driver only; agent-browser stays primary |
| continual-learning | `/add-plugin continual-learning` | skip the plugin |
| docs-canvas, teaching, quantum-metric, sleek, hexby, pr-review-canvas | — | skip |

## Vercel Labs: dev3000 (d3k) and phase

- **d3k** (`pnpm dlx skills add vercel-labs/dev3000 --skill d3k`; Node 24+, pnpm, Chrome, Portless HTTPS): `d3k start --command '<dev cmd>'`, `d3k events --session <id> --after <cursor> --level error --limit 500 --json`, `d3k errors --context --json`, `d3k browser metrics <url> --new-tab --json`, `d3k browser capture <url> --output <ABSOLUTE_NEW_DIR> --runs 3`, `d3k browser compare <ABS_BEFORE_DIR> <ABS_AFTER_DIR> --output <ABS_REPORT.html>`. Verdict: **OPTIONAL when installed, never required**. agent-browser `console`/`errors` stay the default for error evidence; `capture`/`compare` is a manual performance-triage aid (Chrome 153+, visible tab, not for CI); `metrics` is corroboration only, never a budget source.
- **phase** (`npx skills add vercel-labs/phase --skill phase`; MIT, alpha): deterministic source scan, zero-install, Node >= 22: `node <phase skill>/scripts/scan.mjs --json --baseline phase-baseline.json --diff <ref> <paths>` or `npx phase scan --diff <base-ref> --fail-on critical`. Exit 0 advisory, 1 threshold hit, 2 usage error; a committed `phase-baseline.json` makes only NEW findings count. Verdict: **USE as the optional `phase` check** (see `../../goldberry-check/SKILL.md`): new `critical` = error (1 Karat each, max 4), new `high` = warn. Its runtime libraries (`@usephase/core`, `@usephase/react`, alpha), GitHub Action and skill prompts-as-skill are skipped; its `references/*.md` are attributed source material for standard and vision prompts.

## Pairing matrix

Relation: **call it** (goldberry runs the tool and reads its output) | **hand off to it** (another skill/plugin takes over a task) | **adopt** (no install; the mechanism is written into the goldberry skill) | **skip**.

| goldberry skill | External plugin / skill | What it adds | Exact install / invocation | Relation |
|---|---|---|---|---|
| goldberry-discover | ui-ux-pro-max | palettes, font pairings, UX guideline rows as candidate STANDARD.md rules | `npx skills add nextlevelbuilder/ui-ux-pro-max-skill@dc79809 --skill ui-ux-pro-max -y`; `python3 <dir>/scripts/search.py "<q>" --domain color --json` | call it |
| goldberry-discover | agent-compatibility | repo-readiness score | `npx -y agent-compatibility@latest --json .` | call it (lane D1); adopt: exact scores |
| goldberry-standard | hendurhance/ui-ux | reading list | link only | skip |
| goldberry-standard, goldberry-generate | Anthropic frontend-design, Impeccable steer commands, Hallmark themes | design direction while authoring | `npx skills add anthropics/skills@c82f95b --skill frontend-design -y`; `/impeccable shape <target>` | hand off to it |
| goldberry-generate | contextqa | generates and runs tests from requirements/OpenAPI (metered, no sandbox) | `/add-plugin contextqa`; `generate_tests_from_requirements`, `execute_test_plan`, `investigate_failure` | hand off to it, optional, never a default |
| goldberry-check | Impeccable `detect`, Hallmark `sloplint` | extra deterministic slop rules | `npx impeccable@4.13.16 detect <changed files> --json` (`--sarif` or `--github` in CI); `node <skill>/scripts/sloplint.mjs <dir> --json` | call it (review items, never veto); adopt four Impeccable rule mirrors (`slop.ai-palette`, `slop.marquee`, `slop.bounce-easing`, `slop.radial-halo`) |
| goldberry-check | phase scanner | deterministic lifecycle-performance lint (reduced motion, rAF setState, off-screen loops) | `node <phase skill>/scripts/scan.mjs --json --baseline phase-baseline.json --diff <ref> <paths>` | call it: optional check `phase` (`settings.phase.enabled` or `--only phase`) |
| goldberry-standard, goldberry-eye | phase skill `references/*.md` | lifecycle rules as source material, attributed, not vendored | read the phase skill's references | adopt |
| — | phase runtime libs, GitHub Action | alpha library; action redundant with `scan.mjs` | — | skip |
| goldberry-diff | d3k `browser metrics` | single load, `provisional: true`, INP null | `d3k browser metrics <url> --new-tab --json` | skip as budget source (budgets come from `diff.mjs` `perf.json`); corroboration only |
| — | d3k sandbox / harness / MCP | remote execution, gateway spend, env exposure | — | skip, never from goldberry |
| goldberry-check | Bombadil | property-based exploration (`full`) | `npm i -D @antithesishq/bombadil@0.8.1`; `bombadil browser test --headless --time-limit 5m …` | call it |
| goldberry-check (experiments) | PostHog / Statsig / Optimizely SDKs | client-side flag overrides | see table above | call it (optional shortcut behind `gbxp`) |
| goldberry-check (experiments) | LaunchDarkly, GrowthBook, Unleash, Flipt, Flagsmith | no verified browser-test override | — | skip (use `gbxp`) |
| goldberry-check | orchestrate verifier | handoff format and verdict enum | `/add-plugin orchestrate` | adopt (plugin skipped: Cursor cloud) |
| goldberry-check | cli-for-agent | 11 rules for agent-driveable scripts | `/add-plugin cli-for-agent` | adopt (helper-script checklist) |
| goldberry-diff | agent-browser | the browser driver; interactive confirmation of a crop | `npm install -g agent-browser && agent-browser install` | call it |
| goldberry-diff | d3k `browser capture` + `compare` | before/after performance evidence (video, 3-run median, comparability warnings) | `d3k browser capture <url> --output <ABS_NEW_DIR> --runs 3`; `d3k browser compare <before> <after> --output <report.html>` | call it (manual triage only) |
| goldberry-diff | Hallmark `sloplint --before/--kept`, Impeccable `detect --before/--kept` | proves a redesign kept links, fields, handlers | `sloplint.mjs <dir> --before` then `--kept`; `npx impeccable@4.13.16 detect --before <page>.html`, then `detect --kept <page>.html` (exit 1 names the missing items; static `.html` only) | call it (Impeccable: static pages); adopt (ARIA tree diff) |
| goldberry-eye | Pi CLI + GLM (`zai/glm-5.4`, `zai/glm-5.3-flash`) | primary vision provider | `pi -p --no-session --tools read --model zai/glm-5.4 @region.png "<prompt>"` | call it |
| goldberry-eye | Claude CLI | second opinion (`--consensus`) | `claude -p "<prompt> /abs/path.png"` | call it |
| goldberry-eye | dyl visual judge, pstack visual parity, `verify-this` | ordered rubric, three-way verdict, baseline anti-tamper | `/add-plugin dyl-stack`, `/add-plugin pstack` | adopt |
| goldberry-eye | Cursor `playwright` plugin | browser drive where agent-browser is unavailable | `npx -y @playwright/mcp@latest` | hand off to it (fallback only) |
| goldberry-slop | Impeccable `detect`, Hallmark `sloplint`, unslop, Vercel web-design-guidelines | deeper design pass | sections above | call it (LLM ones: review only); adopt four Impeccable rule mirrors |
| goldberry-check | cursor-team-kit `deslop` (cursor/plugins, MIT) | code-slop review of a diff's added lines | `/add-plugin cursor-team-kit`; `npx -y skills add cursor/plugins@4d99b0d5c119e2fed3ae9bc64f5430d3653328a1 --skill deslop -a codex -y` | adopt: the `fixer` check (`fix.symptom-pattern`, `fix.narrative-comment`, `fix.deep-nesting`); pair only for Cursor users |
| goldberry-heal | agent-browser | live DOM inspection for locator repair | `agent-browser open <url>`; `agent-browser snapshot -i`; `agent-browser eval "…"` | call it |
| goldberry-heal | dyl-ready-pr | fixed re-review cap, then "blocked on the open asks"; root-cause gate | `/add-plugin dyl-stack`; `/dyl-ready-pr` | adopt (cap is 2) |
| goldberry-heal | Playwright agents (`npx playwright init-agents --loop=<agent>`) | a bundled healer that **edits assertions and may `test.fixme()`** | `npx playwright init-agents --loop=claude` | skip unedited |
| goldberry-loop | ralph-loop | harness-level re-prompt for Cursor users | `/add-plugin ralph-loop`; `Start a ralph loop: "<prompt>" --max-iterations N --completion-promise "GOLD COMPLETE"` | hand off to it, optional; adopt header line |
| goldberry-loop | pstack overnight contract, hillclimb | goal / finish / permissions / escape hatch; one change per measurement | `/add-plugin pstack` | adopt |
| goldberry-loop | grok-voice fix loop | symptom -> signature -> fix; instrument first | none (skill text) | adopt |
| goldberry-loop | orchestrate failure modes | `cap-hit \| oom \| network-drop \| tool-error \| unknown`; abandon after 2 retries | `/add-plugin orchestrate` | adopt |
| goldberry-loop | advisor | "before declaring done" triggers | `/add-plugin advisor` | adopt triggers; skip plugin |
| goldberry-loop | d3k timeline | console / exception / network evidence for a failing frame | `d3k events --session <id> --after <cursor> --level error --limit 500 --json` | call it (optional when `node <d3k skill>/scripts/runtime.mjs status` is `ready: true`; in-memory, 5,000 events / 8 MiB) |
| goldberry-triage | thermos, `thermo-nuclear-code-quality-review` (cursor/plugins, MIT) | diff-scoped code review, intended-breakage and priority rules; devex regressions, feature-gate leaks | `/add-plugin thermos`; `thermos`; `npx -y skills add cursor/plugins@4d99b0d5c119e2fed3ae9bc64f5430d3653328a1 --skill thermo-nuclear-code-quality-review -a codex -y` | adopt rules and `diff.devex-config-touched`; pair as code-side complement (comments only) |
| goldberry-triage | dyl-review | one mark, at most 7 asks, no praise | `/add-plugin dyl-stack`; `/dyl-review <pr>` | adopt |
| goldberry-triage | pstack `verify-this` | `Claim / Evidence / Reasoning` per finding | `/add-plugin pstack` | adopt |
| goldberry-triage | cursor-team-kit `loop-on-ci` | `gh pr checks --watch --fail-fast` as CI truth; never `--no-verify` | `/add-plugin cursor-team-kit` | adopt |
| goldberry-triage | advisor, pr-review-canvas | second opinion; Canvas diff view | `/add-plugin advisor`; `/add-plugin pr-review-canvas` | skip (optional for Cursor users) |
| goldberry-standard, goldberry-heal | continual-learning | capped design memory | `/add-plugin continual-learning` | adopt (lane D1 owns the file); skip plugin |
| goldberry-standard | sleek, hexby | design generation | `/add-plugin sleek`; `/add-plugin hexby` | skip |
| goldberry-discover, goldberry-standard | `create-verification-skill` (cursor/plugins `pstack`, MIT) | generates a project-local skill that drives the real app: launch, doctor, drive, evidence, cleanup, feature map | `npx -y skills add cursor/plugins@4d99b0d5c119e2fed3ae9bc64f5430d3653328a1 --skill create-verification-skill -a codex -y` | adopt: `doctor.mjs`, `app.ready`; pair only for the generated `verify-<app>` skill (CLI, TUI, API surfaces) |
| goldberry-slop, goldberry-standard | `migrate-oxlint-config` (cloudflare/oxlint-config, Apache-2.0) | passing baseline first, then one rule per commit; an `off` rule records its reason | `npx -y skills add cloudflare/oxlint-config@3a533e662d9a71a839b90f5ad0ab26fccebf1e9a --skill migrate-oxlint-config -a codex -y` | adopt (mechanism only): `slop.rules` reason objects, `trace.override-without-reason`; pair only for an oxlint migration |
| goldberry-standard | `grill-me` (mattpocock/skills, MIT) | decision rounds with recommended answers; facts are looked up, never asked | `npx -y skills add mattpocock/skills@665a2d04a818b88e57e5f535f958794134857c25 --skill grill-me -a codex -y` | adopt: the decision protocol (`references/decision-protocol.md`); pair only for plan stress-tests |
| goldberry-standard, goldberry-generate | `improve-codebase-architecture` (mattpocock/skills, MIT) | churn-weighted scope, deletion test, rated candidates, tracer-bullet tickets with blocking edges | `npx -y skills add mattpocock/skills@665a2d04a818b88e57e5f535f958794134857c25 --skill improve-codebase-architecture -a codex -y` | adopt: `Depends:` (`trace.acceptance-dependency-cycle`), `Assumes:` (`trace.assumption-unchecked`); pair only for refactors outside a gold pass |
| goldberry-slop, goldberry-triage | `interface-review`, `better-*` (jakubkrehel/skills, MIT) | change-scoped interface review: scope block, status column, severity ladder, coverage table; eight domain skills | `npx -y skills add jakubkrehel/skills@f8457b0f6c786ae1342d20ecd85ef8e332d652a2 --skill interface-review -a codex -y`; `--skill 'better-*'` for the eight | adopt: `a11y.removed-signal`, `a11y.reduced-motion-absent`, `slop.vague-label`, `a11y.input-font-under-16`, the triage scope block; pair only without a gold standard |
| goldberry-slop, goldberry-diff, goldberry-standard | `review-animations`, `break-ui`, `fix-layout-shift`, `mobile-native`, `learn-taste` (emilkowalski/skills, MIT) | animation standards with numbers, worst-case data, layout-shift sources, mobile defects, taste as rules | `npx -y skills add emilkowalski/skills@8660acef2380863cd8a6f40febd208e4f396d0d2 --skill review-animations -a codex -y`; `--skill '{break-ui,fix-layout-shift,mobile-native,learn-taste}'` for the other four | adopt: `slop.ease-in`, `slop.slow-ui-animation`, `slop.scale-zero`, `perf.cls-interactive-moved`, taste corrections become rules; pair only for a motion or mobile pass |
| repo packaging | create-plugin | manifest and path gates | `/add-plugin create-plugin` | adopt |

## Supply-chain rule

Vendor third-party skills at a pinned commit sha and review their `SKILL.md` and scripts before use; `npx skills check` can gate CI. Anything that asks for network calls, file exfiltration, or config changes unrelated to its job: do not use, report.

## Reporting third-party results

Report each tool separately as "third-party pass (<tool>): N new review items"; list them with file and one line each; mark them for the human. Never mix them with deterministic findings, never let them change a verdict, and never apply a copy or behaviour change proposed by a tool without spec support.
