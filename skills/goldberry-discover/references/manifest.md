# Manifest schema (`gold/manifest.json`)

The manifest is a JSON file that every script walks: `a11y` visits each page in each role, `tests` finds its fixtures here, `diff` compares pages and endpoints, `bombadil` navigates only pages listed here. An entry that is wrong produces a false finding; an entry that is invented is forbidden by `../SKILL.md`. Comments are not valid JSON: the `//` notes below explain the fields and are never written into the file.

Every page and endpoint must be cited in `gold/DISCOVERY.md` with a `file:line`.

## Top-level keys

| Key | Required | Meaning |
|---|---|---|
| `version` | yes | Always `1`. |
| `settings` | yes | All configuration (below). There is no separate config file. |
| `roles` | no | How to be signed in. |
| `pages` | yes | Navigable URLs. |
| `endpoints` | no | HTTP endpoints `diff` calls with GET. |
| `experiments` | no | A/B and A/B/C experiments; each variant is tested for parity. |

## Settings (`settings`)

| Key | Meaning |
|---|---|
| `app` | Product name and framework, copied from discovery. |
| `app.startCommand` | Shell command that serves the candidate on `{port}` (`ports.candidate`, or the port `app.baseUrl` names). Set: goldberry starts the app itself for every frame and never tests a server it did not start; a port another process holds is an environment error (exit 2) naming the process. `null`: the server you start yourself at `app.baseUrl` is waited for and tested. |
| `app.loadTimeoutMs` | Page-load timeout of the browser scripts (diff capture, a11y), default `60000`. `$GOLDBERRY_LOAD_TIMEOUT_MS` overrides it and the `--load-timeout-ms` flag of `diff.mjs` and `a11y.mjs` overrides both. goldberry passes it to agent-browser as `AGENT_BROWSER_DEFAULT_TIMEOUT` (agent-browser's own limit is 25 s) and kills a command 10 s after it; the `networkidle` wait stays bounded at 30 s. `eye.mjs` loads no page (it reads the diff screenshots). |
| `app.loginPath` | Optional path (or `null`) of the sign-in page. A visit whose final URL is this path, while the page asked for is another one, is reported as "redirected to login" by `a11y.mjs` and never audited as that page. `null`: a final path segment `login`, `log-in`, `signin` or `sign-in` counts. |
| `ports` | `{ dev, staging }` ports or URLs the scripts may target. |
| `baseline` | Directory of the approved baseline (`gold/baseline/`). |
| `browser` | `{ "binary": "agent-browser" }`: the only driver. agent-browser >= 0.44.0; its npm launcher needs Node >= 22. |
| `capture` | `{ viewports, breakpoints, dismiss, settleMs }` for screenshots. `breakpoints` (default `[]`) lists widths whose both sides `diff` also captures (`b-1` and `b`, as tall as the nearest configured viewport). Default viewports: mobile 390×844, tablet 1024×768, desktop 1440×900 (a project may override them; WCAG 1.4.10 Reflow is checked at 320 regardless). || `app.ready` | Optional `{ "text": null, "selector": null }`: after `app.readyPath` answers, the served HTML must contain `text` and match `selector` (`#id`, `.class` or `tag` only) within `app.readyTimeoutMs`, else the apps goldberry starts are refused with an environment error naming what never showed.
| `perf` | `{ "lcp": 2500, "cls": 0.1, "ttfb": 800, "fcp": 1800, "regressionRatio": 1.25 }`: budgets in ms (CLS unitless); a regression also needs more than 100 ms (0.05 for CLS). |
| `vision` | `{ "primary": { "provider": "pi", "model": "zai/glm-5.4", "command": null, "timeoutMs": 120000 } }`: the `eye` script's reviewer. `command` is `null` (use the built-in `pi` call) or a program that replaces it. |
| `slop` | `{ "include": ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.html", "**/*.css", "**/*.scss"], "includeWithElementCalls": ["**/*.ts", "**/*.mts", "**/*.js", "**/*.mjs"], "exclude": ["**/node_modules/**", "**/dist/**", "**/build/**", "gold/**"], "tokensFile": null, "allowEmoji": false, "extraPlaceholders": [], "rules": {} }`. `includeWithElementCalls`: script files linted only when they render markup with a React-style `createElement(type, props)` call (`document.createElement` does not count); `[]` turns it off. `rules` (`slop.rules`): a rule override is `"off"`, `"warn"` or `"error"`, or an object `{ "severity": "off"|"warn"|"error", "reason": "<why>", "by": "<name>", "review": "YYYY-MM" }` (severity required, reason a non-empty string, by and review optional); a bare string that lowers a rule is reported by `trace.override-without-reason`; an override with a reason that turns a rule off or lowers it is a project waiver, reported by the slop check as `waived by project: <reason>` (see goldberry-slop `references/slop-rules.md`). Rule ids are lint ids such as `slop.glow`, `a11y.img-alt`. `tokensFile` (path to the design tokens) enables `slop.raw-color`. `*.test.*`, `*.spec.*` and `*.stories.*` files are never linted. The severity threshold is not a setting: it is the `--fail-on error|warn` flag of `check.mjs`. |
| `openapi` | Path to the OpenAPI file, if any. |
| `tests` | `{ "unitCommand", "playwrightCommand" }`: the project's own runners. Either may be `null`: that check is skipped with a reason. Playwright is never a goldberry dependency. |
| `bombadil` | `{ "enabled": false, "timeLimit": "5m", "spec": "gold/properties.ts", "args": [] }`: property-based testing, full level only (linux-x64/arm64 and Apple Silicon). |
| `safeHosts` | Hosts to which non-GET requests may go. Empty by default. |
| `protected` | Globs only CODEOWNERS may change (default: `gold/tests/**`, `gold/unit/**`, `gold/ACCEPTANCE.md`, `gold/STANDARD.md`, `gold/DESIGN.md`, `gold/copy.md`, `gold/manifest.json`, `gold/properties.ts`, `gold/baselines/a11y-known.json`). |
| `diff` | `{ "worstCase": false }`: with `true`, `diff` also judges every candidate page with injected long text and 12-row lists and captures `*.worst.png`; findings `diff.page.worst-overflow` and `diff.page.worst-clipped` are warnings. Must be `true` or `false`.
| `attempts` | `{ "max": 2 }`: the stop-loss (P4). Attempts are counted per finding fingerprint and reset by themselves when the finding stops failing; `check.mjs --reset-attempts` or `frame.mjs --reset` clears all of them. |
| `phase` | `{ "enabled": false, "skillDir": null, "baseline": "phase-baseline.json", "paths": ["src"] }`: the optional source scan for animation and rendering work (vercel-labs/phase). Findings `phase.<signal>` (new critical = error, new high = warn); `phase.not-installed` is an error when requested with `--only phase`, otherwise skipped with a reason; `phase.failed` means the scan itself crashed. |

## Roles

```json
"roles": [
  { "id": "admin",  "storageState": "gold/auth/admin.json" },
  { "id": "viewer", "storageState": "gold/auth/viewer.json" }
]
```

A page with `"roles": ["admin", "viewer"]` is an authenticated page: `a11y` and `diff` visit it once per role and never signed out. A page with no `roles` is public: they visit it signed out and as every role whose file exists (`--roles admin` on either script keeps only the visitors named, `anonymous` included). A role whose file is missing is not visited when the page lists it (or `--roles` names it): it is an env error (`no-auth-state`, exit 2), never a signed-out visit. A visit that lands on the login page (`settings.app.loginPath`, else a `login`/`signin` path segment) is reported as "redirected to login" (`login-redirect`, exit 2), not audited or diffed. Create each file with a login script under `gold/auth/`, or with `agent-browser state save gold/auth/<role>.json` from a `--cdp`-attached signed-in Chrome. Never commit the files.

## Pages

```json
"pages": [
  {
    "id": "dashboard",
    "path": "/dashboard",
    "roles": ["admin", "viewer"],
    "frozen": true,
    "dismiss": ["#cookie-banner"],
    "states": [ { "id": "empty", "query": "?fixture=empty" } ]
  }
]
```

- `frozen: true`: a pixel change fails `diff` (error). Only for pages a human has approved and that are stable. Default `false`: differences are review items.
- `states`: each is a separate visit; ids look like `dashboard:empty` in reports.
- `mask`: live regions `diff` does not compare (a clock, a counter, a live chart): CSS selectors (`"#clock"`) or `{ "x": 0, "y": 0, "width": 200, "height": 40 }` regions in page pixels. Selector rectangles are measured on every capture (`maskRegions` in `capture.json`); the pixels inside the regions of the baseline and the candidate are skipped. Mask only what changes by itself, never a region to hide a regression.
- `"unverifiedRender": true`: the page is cited in source but was not confirmed to render.
- Do not list pages that mutate data on load or trigger billing, emails or webhooks.

## Endpoints

```json
"endpoints": [
  { "id": "users-list", "method": "GET", "path": "/api/v1/users", "roles": ["admin"], "headers": { "Accept": "application/json" } }
]
```

Only GET endpoints are ever called. A `POST` entry may be documented but is skipped unless the host is in `settings.safeHosts`.

## Experiments

```json
"experiments": [
  { "flag": "pricing-layout", "variants": ["A", "B", "C"], "param": "gbxp", "header": null }
]
```

`"A"` is always the control. `param` defaults to `gbxp`; `header` is `null` or a header name. Scripts apply a variant as `?gbxp=<flag>:<variant>` on every page and endpoint, send the header, and set `GOLDBERRY_EXPERIMENT_FLAG`, `GOLDBERRY_EXPERIMENT_VARIANT` and `GOLDBERRY_VARIANT` for the test commands. See `../../goldberry-generate/references/unit-and-experiments.md`.

## Complete example

```json
{
  "version": 1,
  "settings": {
    "app": { "name": "Acme Console", "framework": "next" },
    "ports": { "dev": 3000 },
    "baseline": "gold/baseline",
    "browser": { "binary": "agent-browser" },
    "vision": { "primary": { "provider": "pi", "model": "zai/glm-5.4", "command": null, "timeoutMs": 120000 } },
    "phase": { "enabled": false, "skillDir": null, "baseline": "phase-baseline.json", "paths": ["src"] },
    "capture": { "viewports": [{ "id": "mobile", "width": 390, "height": 844 }, { "id": "tablet", "width": 1024, "height": 768 }, { "id": "desktop", "width": 1440, "height": 900 }], "dismiss": [], "settleMs": 500, "breakpoints": [] },
    "perf": { "lcp": 2500, "cls": 0.1, "ttfb": 800, "fcp": 1800, "regressionRatio": 1.25 },
    "tests": { "unitCommand": "npx vitest run --dir gold/unit", "playwrightCommand": "npx playwright test --config gold/playwright.config.ts" },
    "bombadil": { "enabled": false, "timeLimit": "5m", "spec": "gold/properties.ts", "args": [] },
    "safeHosts": [],
    "slop": { "include": ["**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.html", "**/*.css", "**/*.scss"], "includeWithElementCalls": ["**/*.ts", "**/*.mts", "**/*.js", "**/*.mjs"], "exclude": ["**/node_modules/**", "**/dist/**", "**/build/**", "gold/**"], "tokensFile": null, "allowEmoji": false, "extraPlaceholders": [], "rules": {} },
    "diff": { "worstCase": false },
    "attempts": { "max": 2 }
  },
  "roles": [
    { "id": "admin", "storageState": "gold/auth/admin.json" },
    { "id": "viewer", "storageState": "gold/auth/viewer.json" }
  ],
  "pages": [
    { "id": "login", "path": "/login", "dismiss": ["#cookie-banner"] },
    { "id": "dashboard", "path": "/dashboard", "roles": ["admin", "viewer"], "frozen": true, "states": [{ "id": "empty", "query": "?fixture=empty" }] },
    { "id": "users", "path": "/settings/users", "roles": ["admin"] }
  ],
  "endpoints": [
    { "id": "users-list", "method": "GET", "path": "/api/v1/users", "roles": ["admin"], "headers": { "Accept": "application/json" } }
  ],
  "experiments": [
    { "flag": "users-table-density", "variants": ["A", "B"] }
  ]
}
```

## How to validate

Run `node gold/scripts/check.mjs --only trace` (first output line: `run <id> -> gold/runs/<id>`). It fails on JSON that does not parse, a page with an unknown role id, or a duplicate id; `findings[].fix` names the field. Never add an entry to make a finding go away.
