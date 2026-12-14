# What good UI does and never does: the four pillars

This is the reference every project's `gold/DESIGN.md` and `gold/STANDARD.md` are cut from. It states, in simple words, what a gold-standard UI is and gives each meaning as numbered, checkable rules.

A gold-standard UI is:

| Pillar | In one sentence |
|---|---|
| **Intuitive** | A person can use it without a manual: they recognise what to do, get told what happened, and are never surprised. |
| **Responsive** | It works at 390, 1024 and 1440 pixels wide (the default capture viewports; WCAG 1.4.10 Reflow is checked at 320), with touch, zoom and reduced motion, without horizontal scroll or hidden controls. |
| **Production-ready** | It is fast, stable, error-free, accessible and designed in every state, as measured on every run. |
| **Enterprise-grade** | It respects roles, tenants, languages and timezones, and it can prove all of that with evidence. |
| **Not AI-slop** | It has no machine-made tells: no decoration applied uniformly, hierarchy expressed by the scale. |

Counts such as "104 of the corpus sites" refer to the 134 `DESIGN.md` files of VoltAgent/awesome-design-md (commit `f263c87`), where the site's own Do's and Don'ts state the rule (1,837 rules in total). Every rule here is written in goldberry's own words; no corpus text is copied (50 corpus files carry a licence that forbids republishing).

How to read each rule:

- **Rule**: one sentence, universally quantified ("Every …", "Never …", "Within N seconds …").
- **Why**: the failure it prevents.
- **Checked here**: `slop.<rule-id>` (the `slop` lint, e.g. `slop.glow`, and the optional Impeccable detector `impeccable:<id>`), `a11y.axe.<axe-rule-id>` and the custom `a11y.<rule>` lint (e.g. `a11y.img-alt`, `a11y.placeholder-as-label`), `test:` (an assertion in `gold/tests/` compiled from an AX id), `unit:` (a case in `gold/unit/`), `bombadil:` (a property in `gold/properties.ts`), `perf:` (the `diff` rules `perf.*-budget` / `perf.*-regressed`), `eye:` (the vision reviewer: advisory, it never passes anything), `manual:` (a human judges).
- **Exception**: when the rule does not apply.
- **Source of a number:** "WCAG 2.x.y", "NN/g", "web.dev" or "Apple HIG" means the threshold was read from that primary source (verified 2026-12-14). "Goldberry convention" means the rule is sound practice without a formal standard behind it: adopt it, but do not cite it as a standard. axe rule ids are given only where they were confirmed; confirm any other with `axe.getRules()` before compiling.

`gold/DESIGN.md` follows the google-labs-code design.md specification (https://github.com/google-labs-code/design.md, `docs/spec.md`), which Impeccable's `document` command writes and its `design-system-*` rules read: tokens as YAML in the front matter (`version`, `name`, `description`, `colors`, `typography`, `rounded`, `spacing`, `motion`, `components`, each key once) and these `##` sections in order: Overview, Colors, Typography, Layout, Elevation & Depth, Shapes, Motion & Micro-interaction, Voice & Content Strategy, Components, Do's and Don'ts. Goldberry adds one optional final section, Agent Prompt Guide. Responsive behaviour lives in Layout; components are H3 under `## Components`; the token tables below map one to one onto the front matter.

IDs are stable: `GB-<pillar><number>` (I intuitive, R responsive, P production, E enterprise, S not-slop). Cite them in DESIGN.md and STANDARD rules.

## Moving a rule into a project's gold standard

1. Copy the sentence into `gold/DESIGN.md` (the `## Do's and Don'ts` section for style) or `gold/STANDARD.md` (for behaviour), reworded with the project's token names and numbers.
2. Name the check in the `Compiled:` line, or write `Manual: <why>`. Never claim a check that does not exist (P1).
3. Delete rules the project has rejected and record it in the design MR. Fewer true rules beat many ignored ones.

---

## Pillar 1: Intuitive: usable without a manual

### Recognition over recall

- **GB-I1** Every screen shows the user's options as visible controls; nothing requires remembering a command, a code or a value from an earlier screen.
  - Why: recognition is faster and error-free; recall is where new users stop.
  - Checked here: `eye`; `manual`.
- **GB-I2** Every page shows where the user is: the page title, the active navigation item and, below the top level, a breadcrumb.
  - Why: orientation prevents the "where am I" pause.
  - Checked here: `test:` the active nav item has `aria-current="page"` and the `h1` names the page.

### Labels and names

- **GB-I3** Every control has a visible label; every interactive element has an accessible name that includes its visible text.
  - Why: an icon or placeholder alone is not a label; WCAG 2.5.3 (Label in Name), 4.1.2.
  - Checked here: `a11y.axe.button-name`, `a11y.axe.link-name`, `a11y.axe.label`; `test:` placeholder-only inputs count is zero.
- **GB-I4** Every button is a verb phrase naming its object ("Save changes", "Delete user"); never "OK", "Submit", "Click here".
  - Why: the label is the instruction and the accessible name at once.
  - Checked here: `test:` forbidden-label scan; `eye`.

### Predictable navigation

- **GB-I5** The main navigation keeps the same items, order and place on every page.
  - Why: a moving menu is a relearned menu.
  - Checked here: `test:` nav labels identical across manifest pages; `node gold/scripts/diff.mjs` on frozen pages.
- **GB-I6** Every link and button does what its name says; nothing navigates away without the user asking.
  - Why: trust is built by kept promises.
  - Checked here: `manual`; `eye`.
- **GB-I7** Controls that act the same look the same: one button shape, one link style, one icon set.
  - Why: 73 corpus sites fix one button shape. Consistent looks let users reuse what they learned.
  - Checked here: `eye`; `unit:` components share the same variant props.

### Consistent components

- **GB-I8** One primary action per view; every other action is outline or text; never two filled buttons side by side.
  - Why: two filled buttons force a comparison the user should not have to make (24 corpus sites).
  - Checked here: `test:` count of primary-variant buttons in `main` equals 1.
- **GB-I9** The same component behaves the same everywhere (a dialog always closes on Escape, a table always sorts on header click).
  - Why: Nielsen's "consistency and standards".
  - Checked here: `unit:` shared component cases; `manual`.

### Feedback

- **GB-I10** Every click or key press shows its result, or a visible change of state, within 100 milliseconds.
  - Why: below about 0.1 s a system feels instantaneous (NN/g response-time limits, 1993; an industry convention, not a standard).
  - Checked here: `test:` a pressed button shows its active or busy state within 100 ms.
- **GB-I11** Any action that does not finish within 1 second shows an indicator that the system is working, with the operation's name; any operation expected to take more than 10 seconds shows a determinate (`aria-valuenow`) progress indicator. A way to cancel every wait longer than 10 seconds is a goldberry convention.
  - Why: NN/g: past 1 s the UI feels sluggish unless it shows it is working; past 10 s a percent-done indicator is needed.
  - Checked here: `test:` click → `role="status"` visible within 1000 ms, or the action complete; `role="progressbar"` with `aria-valuenow` for long operations; `bombadil:` `loadingAlwaysResolves`.
- **GB-I12** Every finished action confirms its outcome in past tense ("Report exported") where the user is looking.
  - Why: silence after an action is the most common usability defect.
  - Checked here: `test:` success-path assertions; `a11y.axe.aria-allowed-attr` plus a `role="status"`/`role="alert"` container (WCAG 4.1.3 Status Messages).

### Destructive actions

- **GB-I13** Every action that deletes or changes stored user data is reversible, confirmed, or checked: a confirmation that names the exact target (or an undo), never a single click; the dialog's initial focus is the safe option.
  - Why: WCAG 2.2 AA 3.3.4 Error Prevention (Legal, Financial, Data) requires one of Reversible, Checked or Confirmed; the named target and the safe default focus are goldberry conventions.
  - Checked here: `test:` destructive-action acceptance example; `bombadil:` role-gated destructive controls.
- **GB-I14** Every destructive control is visually distinct from the primary action and placed away from it.
  - Why: prevents the slip.
  - Checked here: `eye`; `manual`.

### Errors and empty states

- **GB-I15** Every error says what failed, why in plain words, and the next step.
  - Why: see section 8 of this file. The user is stuck exactly when the message appears.
  - Checked here: `test:` error-path acceptance examples.
- **GB-I16** Every list, table and dashboard has a designed empty state that says what belongs there and how to add the first item; "No data" is not an empty state.
  - Why: an empty list without guidance reads as broken.
  - Checked here: `test:` on a manifest `states` entry; `unit:` the empty variant.
- **GB-I17** Every loading state is designed (skeleton or labelled spinner that matches the content's shape), never a blank area.
  - Why: a blank area reads as broken; a mismatched skeleton shifts layout.
  - Checked here: `unit:` loading variant; `eye`.

### Forms

- **GB-I18** Every field validates when focus leaves it or on submit, never on each keystroke; the message sits next to the field and is linked with `aria-describedby` and `aria-invalid="true"`; on submit a summary lists every remaining error and takes focus.
  - Why: WCAG 2.2 AA 3.3.1 Error Identification and 3.3.3 Error Suggestion; the blur timing is a goldberry convention (the NN/g article on it could not be read).
  - Checked here: `test:` form acceptance example; `unit:` error variant.
- **GB-I19** A failed submit keeps everything the user typed.
  - Why: retyping is the fastest way to lose a user.
  - Checked here: `test:` values preserved after failed submit.
- **GB-I20** Error prevention over error correction: use constraints (date pickers, selects, input masks) and show the consequences before the user commits.
  - Why: Nielsen's "error prevention".
  - Checked here: `manual`.

### Nielsen's ten heuristics: what a test can check and what a human must

| # | Heuristic | A test can check | A human must judge |
|---|---|---|---|
| 1 | Visibility of system status | status messages exist after actions (GB-I12), loading indicators resolve (GB-I11) | whether the status is where the user is looking |
| 2 | Match between system and the real world | banned phrases, placeholder names (GB-C2, C3) | whether words match the user's vocabulary |
| 3 | User control and freedom | cancel exists for long waits (GB-I11), Escape closes overlays, back works | whether the undo path is discoverable |
| 4 | Consistency and standards | one button shape, nav identical across pages (GB-I5, I7) | whether two components "feel" the same |
| 5 | Error prevention | destructive confirmations (GB-I13), disabled submit until valid | whether constraints annoy more than they help |
| 6 | Recognition rather than recall | visible labels (GB-I3), breadcrumb present (GB-I2) | whether options are understandable at a glance |
| 7 | Flexibility and efficiency of use | keyboard shortcuts documented and working | whether experts are actually faster |
| 8 | Aesthetic and minimalist design | slop checks, one primary per view (GB-I8) | whether the page feels calm |
| 9 | Help users recognise, diagnose, recover from errors | error copy structure (GB-I15) | whether the next step really solves it |
| 10 | Help and documentation | help links resolve (no 404) | whether the help is useful |

Checked here: rows 1, 4, 5, 6, 9 are `test:`; the rest are `manual:` with `eye` flags.

---

## Pillar 2: Responsive: works at 390, 1024 and 1440

### Viewports

- **GB-R1** Every page fits the viewport at 390, 1024 and 1440 pixels wide (the default capture viewports, overridable in `settings.capture.viewports`; WCAG 1.4.10 Reflow is checked at 320) with no horizontal page scroll.
  - Why: a page that scrolls sideways hides actions.
  - Checked here: `diff.page-horizontal-overflow` (error) at each viewport; `test:` `scrollWidth <= clientWidth`; `bombadil:` tables fit the viewport.
- **GB-R2** Every page reflows to 320 CSS px (WCAG 1.4.10 Reflow) without loss of content or function, except content that genuinely needs two dimensions.
  - Why: 400% zoom users.
  - Checked here: `test:` at 320 px, no horizontal scroll and all controls visible.
- **GB-R3** The layout changes only at the documented breakpoints (default 480 / 768 / 1024 / 1280 / 1440).
  - Why: corpus standard set: 768 mentioned by 150 sections, 1024 by 94, 1280 by 77.
  - Checked here: `diff.mjs` at manifest viewports; `eye`.

### Touch and pointer

- **GB-R4** Every pointer target is at least 24×24 CSS px or meets a WCAG 2.5.8 exception (spacing, equivalent, inline); primary touch targets are at least 44×44 CSS px (Apple HIG 44 pt, Material 48 dp; 44×44 is WCAG 2.5.5, AAA).
  - Why: 24 is the AA minimum; 44 is the platform-native convention and what 101 corpus sites state.
  - Checked here: `a11y.axe.target-size` (axe-core 4.14) plus `test:` `getBoundingClientRect()` for the 44 px touch floor on every `a, button, input, select, [role=button]`.
- **GB-R5** Nothing appears on hover only: hover-revealed content is also shown on keyboard focus, can be dismissed with Escape without moving focus, and stays while the pointer moves onto it (WCAG 1.4.13 Content on Hover or Focus).
  - Why: there is no hover on touch, and no Escape route means a trapped popover.
  - Checked here: `test:` `focus()` → visible, `press("Escape")` → hidden, `hover()` the trigger then `hover()` the popover.
- **GB-R6** Text scales to 200 % without clipping or loss (WCAG 1.4.4).
  - Why: low-vision users.
  - Checked here: `test:` at 200 % zoom (or 320 px equivalent), no clipped text: `eye`.

### Tables

- **GB-R7** Every table either reflows to cards or scrolls horizontally inside its own container, with a visible affordance; the page itself never scrolls sideways.
  - Why: see GB-R1.
  - Checked here: `test:` container `overflow-x` and page `scrollWidth`.

### Layout rules from the corpus

- **GB-R8** Cards rest flat: no drop shadow at rest; depth comes from 1px `hairline` borders or a surface step.
  - Why: 104 corpus sites; the most frequent machine-made tell.
  - Checked here: `impeccable:gpt-thin-border-wide-shadow`, `impeccable:hard-offset-shadow` when the Impeccable detector is installed; otherwise `eye`.
- **GB-R9** Sections separate by alternating surfaces (canvas and `canvas-soft`) or by hairlines, never by colour strips or extra borders.
  - Why: 37 corpus sites.
  - Checked here: `eye`.
- **GB-R10** All buttons share one radius; controls and containers may use two fixed tiers (8 px controls, 12 px cards); no in-between radii.
  - Why: 73 sites one button shape, 28 disciplined card radius, 20 two-tier.
  - Checked here: `impeccable:border-accent-on-rounded`; `eye`.
- **GB-R11** All spacing uses a 4 px-based scale (`4, 8, 12, 16, 24, 32, 48, 64, 96`); related items 8–16 px apart, groups 24 px or more.
  - Why: corpus dominant ladders; rhythm.
  - Checked here: `impeccable:monotonous-spacing`.
- **GB-R12** Navigation collapses to a named menu button below 768 px.
  - Why: 83 corpus sites.
  - Checked here: `test:` menu button visible with accessible name at 390.

---

## Pillar 3: Production-ready

### Speed (Core Web Vitals)

`settings.perf` in `gold/manifest.json` holds the budgets; the `diff` script reports `perf.<metric>-budget` and `perf.<metric>-regressed` (severity warn):

```json
"perf": { "lcp": 2500, "cls": 0.1, "ttfb": 800, "fcp": 1800, "regressionRatio": 1.25 }
```

The thresholds are the Core Web Vitals "good" values as published by web.dev (LCP 2.5 s, CLS 0.1, INP 200 ms, FCP 1.8 s, TTFB 800 ms). They are defined on **field data at the 75th percentile**. Goldberry measures a single load in a browser, so every number it produces is a **lab estimate**: it uses the same thresholds, is reported as `warn`, and never vetoes on its own. A regression is a metric more than `regressionRatio` times its baseline.

| Metric | Good (ms unless noted) | How goldberry measures it | Caveat |
|---|---|---|---|
| TTFB | 800 | `performance.getEntriesByType("navigation")[0].responseStart` per manifest page and endpoint | Lab estimate |
| FCP | 1800 | `PerformanceObserver` type `paint`, name `first-contentful-paint` | Lab estimate |
| LCP | 2500 | last `largest-contentful-paint` entry's `startTime` | Lab estimate; can change with scroll |
| CLS | 0.1 | sum of `layout-shift` entries without `hadRecentInput`, over the visit plus a settle period | Lab estimate |
| INP | 200 good, 500 poor | `event` timing entries exist only after an interaction: a scripted click, then the entry's `duration` | INP needs real interaction; a robot click is one sample, not a distribution |

A lab measurement is a single-sample estimate. dev3000 (d3k) states the same caveat about its own `browser metrics` output: it is "not Lighthouse or field data", `provisional: true`, and INP needs real interaction. A lab run therefore never passes or fails a Web Vitals budget on its own. For the real numbers use the project's RUM, or (when installed) `d3k browser metrics <url> --new-tab`.

- **GB-P1** Every manifest page meets the budgets above; a metric more than `regressionRatio` times its baseline is a regression. Both are warnings to a human, never a veto.
  - Why: the Web Vitals thresholds mark where users perceive slowness.
  - Checked here: `perf.lcp-budget`, `perf.cls-budget`, `perf.ttfb-budget`, `perf.fcp-budget`, `perf.*-regressed` (warn).
- **GB-P2** No interaction in the critical flow takes longer than 500 ms from input to next frame.
  - Why: 500 ms is the Web Vitals "poor" floor for INP.
  - Checked here: `test:` scripted click, then the `event` timing entry's `duration`.
- **GB-P2b** Lists of 1,000 rows or more are virtualised (react-window, TanStack Virtual, AG Grid) so the DOM node count stays bounded with a 10,000-row fixture. The node budget is a goldberry convention, set per project in the standard.
  - Why: an unvirtualised long list freezes the main thread.
  - Checked here: `test:` render 10k rows, count `document.querySelectorAll("*")`, compare with the project's budget.

### Errors

- **GB-P3** No uncaught exception, unhandled promise rejection or console error is raised on any manifest page.
  - Why: a console error is a bug the user has not noticed yet.
  - Checked here: `bombadil` defaults (uncaught exceptions, unhandled rejections, error logs, HTTP 4xx/5xx); `impeccable:script-error`; `test:` console listener in each test.
- **GB-P4** Every failed request shows a designed error state and a retry action; no request fails silently.
  - Why: GB-I15 for the network.
  - Checked here: `test:` with a route mocked to fail.

### Every state designed

- **GB-P5** Every component documents and renders these states: default, hover, active, focus-visible, disabled, loading, empty, error (the last three only where meaningful: lists, fetches, forms).
  - Why: the corpus names only hover/active/focus/disabled/error variants; loading and empty appear in zero files. Undesigned states are where generated UI fails.
  - Checked here: `unit:` one case per declared state (`trace.component-without-unit-test`); `eye`.
- **GB-P6** Disabled controls are `aria-disabled` or `disabled`, never merely greyed, and explain why or are hidden.
  - Checked here: the `a11y.axe.*` rules; `unit:`.

### Accessibility (WCAG 2.2 AA)

- **GB-P7** Text contrast at least 4.5:1, large text 3:1, UI parts and focus rings 3:1, in every theme and on every accent fill.
  - Checked here: `a11y.axe.color-contrast` (in the browser only: jsdom has no layout or colour engine, so unit-level axe is structural only).
- **GB-P8** A visible focus indicator on every focused element, never hidden behind a sticky header or overlay (WCAG 2.4.7, 2.4.11).
  - Checked here: `test:` Tab walk, then `document.elementFromPoint` at the focused element's centre returns the element itself (axe has no rule for 2.4.7 or 2.4.11); `unit:` for `:focus-visible` styling.
- **GB-P9** Every interactive element exposes name, role and value (WCAG 4.1.2); no clickable `div` without a role and keyboard handling.
  - Checked here: `a11y.axe.button-name`, `a11y.axe.link-name`, `a11y.axe.select-name`, `a11y.axe.label`, `a11y.axe.aria-command-name`, `a11y.axe.nested-interactive`, `a11y.axe.aria-dialog-name`.
- **GB-P10** Every page has a unique, descriptive `title` and a valid `lang`; images have `alt`; one `h1` per page and headings increase one level at a time (goldberry convention).
  - Checked here: `a11y.axe.document-title`, `a11y.axe.html-has-lang`, `a11y.axe.html-lang-valid`, `a11y.axe.image-alt`, `a11y.axe.heading-order`, `a11y.axe.page-has-heading-one`.
- **GB-P11** Every function is operable from the keyboard with no trap.
  - Checked here: `test:` Tab walk; `manual` audit.

### Motion that does not waste the browser's work

The motion rules follow the principles of vercel-labs/phase (MIT, status Alpha), a "lifecycle-aware UI performance layer for the web": a UI has lifecycle inputs, visibility and reduced motion among them, and every loop must respond to them. phase's deterministic source scanner `scripts/scan.mjs` (zero-install, Node 22+) signals include `setstate-in-raf` (critical) and `missing-reduced-motion`. In goldberry this is the optional `phase` stage: `node gold/scripts/check.mjs --only phase` when the phase skill is installed (`npx skills add vercel-labs/phase --skill phase`). Findings are `phase.<signal>` (new critical = error, new high = warn), `phase.not-installed` (error when requested with `--only phase`, skipped with a reason otherwise) and `phase.failed`.

- **GB-P12m** Prefer CSS or a browser API (transitions, animations, the Web Animations API, IntersectionObserver) over a JavaScript frame loop whenever they can express the behaviour; when a loop is unavoidable it pauses when the element is off-screen, when the tab is hidden, and under `prefers-reduced-motion`.
  - Why: a `requestAnimationFrame` loop that runs off-screen or in a hidden tab does work nobody sees.
  - Checked here: `phase.missing-reduced-motion` and the off-screen/hidden signals; `test:` no running animations under `reducedMotion: "reduce"` and when the page is hidden.
- **GB-P12n** Keep frame work out of component state and layout reads: no `setState`/`dispatch` inside `requestAnimationFrame`, no forced reflow per frame (read, then write), no per-frame allocations.
  - Why: per-frame state updates re-render the whole tree; interleaved reads and writes force a layout every frame. The scanner names the first `setstate-in-raf` (critical).
  - Checked here: `phase.setstate-in-raf` and the reflow signals.
- **GB-P12o** Share one frame clock and reuse observers (one `requestAnimationFrame` loop, one `IntersectionObserver` or `ResizeObserver` per concern) instead of one per component.
  - Checked here: `phase.*` signals; `manual`.
- **GB-P12p** Delay non-critical rendering: off-screen or below-the-fold content is deferred (`content-visibility: auto`, `WhenVisible`/`WhenIdle`-style deferral, `requestIdleCallback`) and never rendered on the critical path.
  - Checked here: `phase.*` signals; `test:` long-task count on a page load is zero above 50 ms (goldberry convention).

### Visual stability

- **GB-P12** No layout shift after first paint beyond CLS 0.1; images and skeletons reserve their space.
  - Checked here: `perf.cls-budget`.
- **GB-P13** Every page looks identical on two consecutive loads (no random order, no unseeded clocks).
  - Why: required for `frozen: true` pages and for deterministic reproduction.
  - Checked here: `node gold/scripts/diff.mjs` on frozen pages.

### Large data and browsers

- **GB-P14** Browser support is declared (browserslist `defaults` or a project list) and the manifest's pages pass in every browser of that matrix.
  - Checked here: `npx browserslist` output committed and compared; `tests` with the runner's browser projects; `manual` for the matrix definition.
- **GB-P15** No page renders `undefined`, `null`, `NaN`, `[object Object]` or `Infinity` as visible text.
  - Checked here: `test:` forbidden-string scan.

### Monitoring and privacy

- **GB-P16** Every uncaught error is reported to the project's error monitor with a release tag; the report is visible on every page in `errors`.
  - Checked here: `test:` the monitor's SDK is initialised; `manual` for the dashboard.
- **GB-P17** No secret, token, session id or personal data appears in the DOM, in URLs, in logs or in error reports (redaction before send).
  - Checked here: `bombadil:` no secrets in the DOM; `manual` for the redaction rules.

---

## Pillar 4: Enterprise-grade

### Access control at the UI

The rules in this pillar are **goldberry conventions** unless a WCAG criterion is cited: there is no public standard for UI-level RBAC, audit or tenant isolation. A hidden control is cosmetic unless the server enforces it; every rule below is tested with the role's own session against a direct request as well.

- **GB-E1** A control the user's role may not use is not rendered (or visibly disabled with a reason), and the action behind it is refused by the server when called directly with that role's session.
  - Why: hiding alone is cosmetic; probing finds the endpoint.
  - Checked here: `test:` as role X `toHaveCount(0)`, then the request with X's session returns 403/404; `bombadil:` role-gated destructive controls.
- **GB-E2** A direct URL to a forbidden page shows an access message or redirects; never a partial page.
  - Checked here: `test:` per role.
- **GB-E3** Every tenant's data stays inside that tenant: no element, attribute or response of another tenant ever reaches the page.
  - Why: the one defect that ends customer trust.
  - Checked here: `bombadil:` tenant isolation; `test:` tenant-isolation example.
- **GB-E4** Every destructive or administrative action is written to the audit log with actor, action, object, UTC timestamp and tenant (goldberry convention).
  - Checked here: `test:` intercept the audit request and assert its fields; `manual` for the backend.
- **GB-E5** An expired session returns the user to login with no partial data, and after signing in again returns to the destination they asked for (goldberry convention).
  - Checked here: `test:` clear cookies, visit a deep link, sign in, land back on the original URL.

### Languages and formats

- **GB-E6** Every user-facing string comes from the i18n catalogue; no hard-coded English in components.
  - Checked here: `test:` switch locale and assert a known string changes; `manual`.
- **GB-E7** The layout mirrors under `dir="rtl"`; nothing breaks direction by hard-coded `left`/`right`.
  - Checked here: `test:` set `dir="rtl"` and re-run the reflow assertions; `eye`.
- **GB-E8** Dates and times show the user's timezone and format; numbers use the locale's separators; currencies are labelled.
  - Checked here: `test:` with `locale: "de-DE"` and `timezoneId: "America/New_York"` at a DST boundary (`page.clock`); `unit:` format functions per locale.
- **GB-E9** Labels wrap or truncate with a tooltip, never clip, under the project's longest-text locale or a pseudo-locale (goldberry convention).
  - Checked here: `test:` with `locale: "de-DE"` and a long-text fixture at 390: `scrollWidth <= clientWidth` on every label.

### Density and evidence

- **GB-E10** The product offers a comfortable and a compact density; both use the same tokens scaled by the spacing step.
  - Checked here: `eye`; `manual`.
- **GB-E11** Accessibility conformance is evidenced: the `a11y` check's per-page results feed a current ACR (a completed VPAT) for WCAG 2.2 AA, plus Section 508 or EN 301 549 where procurement requires it; known exceptions live in `gold/baselines/a11y-known.json` as finding fingerprints (`{ "known": ["<fingerprint>"] }`, copied from a run's `check.json`), each approved by a human. Automated results cover the automatable criteria only; manual and assistive-technology testing fill the rest.

  - Checked here: `node gold/scripts/report.mjs` Coverage table; `manual` for the document.

### The five token tables the corpus lacks

A SOC console needs these; no corpus file defines them. They are goldberry's authored defaults.

**Severity palette** (status only; never a CTA fill; always paired with a text label and an icon)

| Token | Light bg / ink | Dark bg / ink | Use |
|---|---|---|---|
| `critical-bg` / `critical-ink` | `#FEECEB` / `#B42318` | `#3B1210` / `#F97066` | Active breach, data loss |
| `high-bg` / `high-ink` | `#FFF1E6` / `#B54708` | `#3A2111` / `#FDA574` | Confirmed threat |
| `medium-bg` / `medium-ink` | `#FEF7C3` / `#8A6A00` | `#2E2A0A` / `#FDE372` | Needs review |
| `low-bg` / `low-ink` | `#E8F1FF` / `#1D4ED8` | `#101D33` / `#84ADFF` | Informational finding |
| `info-bg` / `info-ink` | `#EEF0F3` / `#475467` | `#1C2024` / `#A4B0BE` | Neutral status |
| `success-bg` / `success-ink` | `#E7F6EC` / `#067647` | `#0D2117` / `#6CE9A6` | Resolved |

**Z-index layers**

| Token | Value | Use |
|---|---|---|
| `z-base` | 0 | Page content |
| `z-sticky` | 10 | Sticky table headers, inline bars |
| `z-dropdown` | 20 | Menus, selects, date pickers |
| `z-header` | 30 | Sticky app header |
| `z-drawer` | 40 | Side panels |
| `z-modal` | 50 | Dialogs, command palette |
| `z-toast` | 60 | Notifications |
| `z-tooltip` | 70 | Tooltips over everything |

**Motion tokens** (all 0 ms under `prefers-reduced-motion: reduce`)

| Token | Value | Use |
|---|---|---|
| `duration-instant` | 0 ms | Hover colour |
| `duration-fast` | 100 ms | Press, toggle |
| `duration-base` | 160 ms | Menus, tooltips |
| `duration-slow` | 240 ms | Drawers, page transitions |
| `ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | Entering |
| `ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | Moving |
| Never | bounce, elastic, anything over 400 ms | |

**Data-viz palette** (series order fixed; every series also labelled by text or shape)

| Token | Light | Dark | Use |
|---|---|---|---|
| `chart-1` | `#1D4ED8` | `#84ADFF` | Primary series |
| `chart-2` | `#067647` | `#6CE9A6` | Secondary |
| `chart-3` | `#B54708` | `#FDA574` | Tertiary |
| `chart-4` | `#6E29C7` | `#C3A6FF` | Quaternary |
| `chart-5` | `#B42318` | `#F97066` | Alert series |
| `chart-6` | `#0E7490` | `#67E3F9` | Fifth |
| `chart-grid` | `#E4E7EC` | `#2A2F36` | Grid lines |
| `chart-axis-ink` | `#475467` | `#A4B0BE` | Axis labels |

**Loading / empty / error variants** (component token entries)

| Variant | Surface | Ink | Content |
|---|---|---|---|
| `-loading` | `surface` | `ink-subtle` | 3 skeleton lines matching row height, `aria-busy="true"`, visible label "Loading …" |
| `-empty` | `surface-soft` | `ink-muted` | One-line purpose, one primary action, no illustration |
| `-error` | `error-bg` | `error-ink` | What failed, why, next step, retry button |

---

## Pillar 5: Not AI-slop

Every tell below is **decoration applied uniformly** instead of **hierarchy expressed by the scale**. The alternative is always the same move: remove the decoration; use the type scale, the ink tiers, the surface ladder and the spacing rhythm.

| Tell | Rule id (`slop.` = our lint, `impeccable:` = the Impeccable detector) | Corpus evidence | Write this instead |
|---|---|---|---|
| A drop shadow on every resting card | `impeccable:gpt-thin-border-wide-shadow`, `impeccable:hard-offset-shadow` | 104 sites forbid | Flat cards with 1px `hairline` or a surface step (GB-R8) |
| Stacked, multi-layer "material" shadows | same | 24 sites | At most two light levels, only for floating layers |
| Gradient on buttons, text, icons, sections | `slop.gradient-text`, `slop.default-gradient`, `impeccable:gradient-text` | 47 sites limit gradients | Solid `primary`; gradient banned or at most one hero asset |
| Mesh, aurora, radial glow, spotlight cards | `slop.glow`, `slop.glassmorphism`, `impeccable:radial-halo`, `impeccable:radial-spotlight-glow`, `impeccable:dark-glow` | 12 sites: "another SaaS template" | Flat tinted surface; one signature ornament at most |
| Purple-to-cyan palette, neon on dark | `impeccable:ai-color-palette` | Not in the corpus; the AI default | A closed, brand-specific palette |
| Cream background by reflex | `impeccable:cream-palette` | 19 sites tint their canvas | A tint chosen from the brand |
| Bold display headings (700+) | typography (`eye`) | 47 sites cap weight | Weight 500–600 |
| Loose headlines without negative tracking | typography (`eye`) | 45 sites | Tracking of −2 to −5 % of size; never more (`impeccable:extreme-negative-tracking`) |
| Flat type hierarchy | `impeccable:flat-type-hierarchy` | Corpus sizes spread 12→48 px | At least one 1.25× step |
| Overused face swapped in | `impeccable:overused-font` | 23 sites forbid replacing the brand face | The brand family |
| Everything in rounded cards | `impeccable:nested-cards`, `impeccable:edge-flush-cards` | 28 + 10 sites | Open rows and hairlines |
| Card inside a card | `impeccable:nested-cards` | 10 sites forbid card-based sections | Headings, spacing, dividers |
| One spacing value everywhere | `impeccable:monotonous-spacing` | Named by the rule | 8–16 inside groups, 24+ between (GB-R11) |
| Accent border on a rounded card | `impeccable:border-accent-on-rounded`, `impeccable:side-tab` | Named by the rule | Full border, background tint, or leading icon |
| Second accent hue | (`eye`) | 62 sites | One accent, role-bound (34 sites scarce; 31 sites off body text and cards) |
| Colours lifted from imagery | (`eye`) | 17 sites | Palette tokens only |
| Ad-hoc mid-grey text | (`eye`) | 9 sites | `ink-muted`, `ink-subtle` tiers |
| Stock or shape-assembled illustration | `impeccable:shape-assembled-illustration` | 27 + 9 sites want real product UI | Real product UI, real code |
| Repeating stripes, grid backgrounds | `impeccable:repeating-stripes-gradient`, `impeccable:codex-grid-background` | Named by the rule | Plain tinted canvas |
| Marquee, pulsing dot, blinking cursor | `impeccable:marquee`, `impeccable:pulsing-dot`, `impeccable:blinking-cursor` | Named by the rule | Static, labelled indicators |
| Bounce easing | `impeccable:bounce-easing` | Named by the rule | Ease-out 100–240 ms |
| Icons in decorated tile stacks | `impeccable:icon-tile-stack` | Named by the rule | Icon at grid size next to its label |
| Editorial template staples: italic serif display, hero eyebrow chip, numbered section labels, kicker above every heading | `impeccable:italic-serif-display`, `impeccable:hero-eyebrow-chip`, `impeccable:numbered-section-labels`, `impeccable:kicker-above-heading` | Eyebrows are legitimate on 32 sites when the brand declares them | A plain heading in the scale |
| Em dashes everywhere | `impeccable:em-dash-overuse` | The copy tell | Commas, colons, full stops |
| Marketing buzzwords, aphorisms, "Welcome to the future of…" | `slop.generic-heading`, `impeccable:marketing-buzzword`, `impeccable:aphoristic-cadence`, `impeccable:theater-slop-phrase` | Named by the rule | Plain verbs naming the object |
| Oversized H1 inside a product UI | `impeccable:oversized-h1` | Named by the rule | `h1` at 24–32 px in app views |
| Defects: broken images, buried raster, occluded text, hidden-at-rest content, script errors | `impeccable:broken-image`, `impeccable:buried-raster`, `impeccable:text-occlusion`, `impeccable:content-hidden-at-rest`, `impeccable:script-error` | Functional | Fix the defect |

Clusters that AI-generated design falls into (from Anthropic's `frontend-design` skill, Apache-2.0), all caught by the rules above: warm cream `#F4F1EA` + high-contrast serif + terracotta `#D97757` (`impeccable:cream-palette`); near-black + one acid accent; broadsheet hairline newspaper columns; the "SaaS-card kit" of identical rounded cards with the same `rgba(0,0,0,.1)` shadow; template chrome: an ALL-CAPS tracked eyebrow over every heading, middle-dot meta strings `A · B · C`, `WORD — fragment` labels, `→` appended to links; typography tells: accenting one word of a headline, all-caps labels, labels nobody needs.

**Where the `slop` rules come from.** The deterministic gate is Impeccable (pbakaus/impeccable, Apache-2.0): `npx impeccable@4.13.14 detect <paths> --json`, 63 rules, exit 0 clean / 2 findings / 1 unscannable. Hallmark's `sloplint.mjs` (MIT, zero dependencies) is a second opinion on pages goldberry generated itself (its gates 20 and 48 fail third-party code). unslop (heydamir/unslop, CC-BY-4.0) is linked, never copied. Vercel's `web-design-guidelines` skill (`npx skills add vercel-labs/agent-skills --skill web-design-guidelines`) is the LLM-review rubric. All of them agree on: purple-to-blue gradients, glow, eyebrow labels, Inter as default, nested cards, emoji icons, buzzword copy, middle-dot meta.

Related typographic rules from the corpus, checked by `eye`: display weight capped (47), negative letter-spacing (45), eyebrow convention (32), body text not pure black (14), tabular numerals for data, mono for code only, sentence case (19).

---

## 6. Recommended defaults: component libraries

Pick one library per product and declare it under `## Components` in `DESIGN.md` with its token bridge. Do not mix two.

| Library | Pick it when | Notes for a gold standard |
|---|---|---|
| **shadcn/ui** (Radix primitives, Tailwind) | React/Next app that wants full ownership of component source; the most common choice for new SaaS | Components are copied into the repo, so `eye` and `a11y` findings are fixable in place. Tokens as CSS variables in the Tailwind theme; `radius` is one variable (GB-R10 made easy) |
| **Radix UI** (primitives only) | A design team and your own styling layer; accessibility behaviour must be best-in-class | Unstyled; every visual rule comes from your tokens |
| **Base UI** | React; shadcn-style ownership with a newer, stricter primitive set | Same fit as Radix; fewer examples; verify aria patterns against `a11y` |
| **Ark UI** | React, Vue or Solid from one primitive set; multi-framework product | Mirrors Radix's API; state-machine based |
| **React Aria** | Deepest accessibility (drag and drop, date pickers, menus) with your own styling layer | Hooks, not components; strongest keyboard behaviour |
| **Headless UI** (Tailwind Labs) | Tailwind project needing only menus, lists, dialogs, comboboxes, tabs, disclosures | Smallest set; build table, toast, form on the same primitives |
| **Geist** (Vercel) | Developer tool wanting the flat, hairline, 6–8 px radius look | Closest existing system to the corpus's most-stated rules; ships tokens |
| **Carbon** (IBM) | Enterprise suites, dense data tables, regulated industries | 48 px targets, four-level elevation, danger and error variants exist; heavy to re-theme |
| **Polaris** (Shopify) | Commerce and merchant-facing admin | Strong empty/error/loading guidance; opinionated tokens |
| **Fluent** (Microsoft) | Inside the Microsoft ecosystem | Dense; hybrid of web and desktop idioms |
| **Material (Angular Material, MUI)** | Angular, or teams already fluent in Material | Elevation is shadow-based: override levels 1–3 to hairlines to satisfy GB-R8 |

Rule of thumb: no design system yet → shadcn/ui + a closed palette + flat cards; a brand exists → the library that matches its framework, re-themed from tokens. Never mix libraries to fill a gap; build the missing component on the same primitives.

## 7. Token naming

Role-based nouns; no hue names; no numeric ramps.

### Color roles

| Group | Tokens | Notes |
|---|---|---|
| Canvas | `canvas`, `canvas-soft`, `inverse-canvas` | Page background and alternated bands |
| Surfaces | `surface-soft`, `surface`, `surface-raised`, `surface-overlay` (or `surface-1…4`) | One ladder per theme |
| Text | `ink`, `ink-muted`, `ink-subtle`, `ink-inverse` | Three tiers plus inverse |
| Lines | `hairline`, `hairline-soft`, `hairline-strong` | 1 px borders at three strengths |
| Action | `primary`, `primary-hover`, `primary-pressed`, `on-primary` | The single accent |
| Link | `link` (optional) | Only if links are not `primary` |
| Status | `success`, `warning`, `error`, `info` + `-bg`/`-ink` variants | Status only |
| Severity | `critical`, `high`, `medium`, `low` + `-bg`/`-ink` | SOC consoles |
| Focus | `ring-focus` | 2 px outline colour |
| Data | `chart-1…chart-6`, `chart-grid`, `chart-axis-ink` | Series order fixed |

Corpus usage: `canvas` 129 files, `primary` 126, `ink` 122, `hairline` 122, `surface` 51, `ink-muted` 46. Each token is defined once per theme; dark mode is a second ladder, never an inversion.

### Type scale

| Token | Default size / weight / line-height / tracking |
|---|---|
| `display` | 48 px / 600 / 1.1 / −0.02em (hero only) |
| `heading-xl` | 40 px / 600 / 1.1 / −0.02em |
| `heading-lg` | 32 px / 600 / 1.2 / −0.01em |
| `heading-md` | 24 px / 600 / 1.25 / 0 |
| `heading-sm` | 20 px / 600 / 1.3 / 0 |
| `body-lg` | 18 px / 400 / 1.55 / 0 |
| `body` | 16 px / 400 / 1.5 / 0 |
| `body-sm` | 14 px / 400 / 1.43 / 0 |
| `caption` | 12 px / 500 / 1.33 / 0.01em |
| `button` | 14 px / 500 / 1.2 / 0 |
| `eyebrow` | 12 px / 600 / 1.2 / +0.06em uppercase (only when the brand declares it) |
| `code` | 13 px / 400 / 1.5 / 0 mono |

Corpus-most-used sizes: 14 px (315 uses), 16 (294), 18 (152), 12 (150), 20 (107), 24 (94). Weights: 400 (683), 500 (458), 600 (317). Size floor: nothing below 12 px.

### Spacing scale

`xxs 4 · xs 8 · sm 12 · md 16 · lg 24 · xl 32 · xxl 48 · section 64 · section-lg 96 · hero 128`. Corpus: `xxs` 4 px in 117 files, `section` 96 px in 31. Section padding collapses to 32–48 on mobile.

### Radius

`none 0 · xs 4 · sm 6 · md 8 · lg 12 · xl 16 · full 9999`. Corpus dominant set: `xs 4 · sm 6–8 · md 8 · lg 12 · xl 16 · full 9999`. Console-like products: 6–8 px controls, 8–12 px containers.

### Elevation

| Level | Treatment | Use |
|---|---|---|
| 0 | Flat on canvas | Page sections, inline groups |
| 1 | `surface` + 1 px `hairline` | Cards, table rows, inputs |
| 2 | `surface-raised` + 1 px `hairline-strong` + one soft shadow | Popovers, dropdowns, toasts |
| 3 | `surface-overlay` + modal shadow | Modals, command palettes |
| Focus | 2 px `ring-focus` outline, 2 px offset | Any focusable element |

Z-index, motion, severity, data-viz and loading/empty/error tokens: see the five token tables under Pillar 4.

## 8. Copy defaults (the rulebook behind `gold/copy.md`)

- **GB-C2** Sentence case, plain verbs, no "seamless", "effortless", "powerful", "unlock", "supercharge", "robust", "leverage", "simply". Checked: `slop.generic-heading`, `impeccable:marketing-buzzword`, `impeccable:aphoristic-cadence`, `impeccable:theater-slop-phrase`; `test:` forbidden-phrase scan.
- **GB-C3** Never "Lorem ipsum", "John Doe", "Acme", "test@test.com", "TODO", "Coming soon". Checked: `slop.lorem-ipsum`, `slop.placeholder-name`; `test:` forbidden-string scan.
- No em dash, no emoji in labels, no exclamation mark in errors. Checked: `impeccable:em-dash-overuse`, `slop.emoji-in-ui`.
- A missing value is a muted dash or "Not set", never "null" or red.
- Loading text names the operation and the progress.
- Confirmation for destructive actions names the target; success is past tense.
- One voice: "you" for the user; the product is "we" or unnamed; never blame the user.

## 9. Default Do's and Don'ts for a project with no design system

Copy into the `## Do's and Don'ts` section of `gold/DESIGN.md` (under 3000 characters; keep only what is true for the project). This section is fed verbatim to the vision reviewer.

**Do**
- Use `canvas` for the page and `surface` with a 1 px `hairline` for every card, row and input.
- Reserve `primary` for one action per view; make every other action an outline or text button.
- Set headings at weight 600 with negative tracking; body at 400 with 1.5 line height.
- Separate related items by 8–16 px and unrelated groups by 24 px or more.
- Use `success`, `warning`, `error` and the severity tokens only for status, with a text label beside the colour.
- Show a 2 px `ring-focus` outline on every focused element.
- Give every list an empty state that explains what belongs here and how to add it.
- Write error messages as: what failed, why, the next step.
- Use one icon set at 20 px with one stroke weight.
- Use the same radius for all buttons and a second, larger radius for containers.

**Don't**
- Don't put a drop shadow on a card at rest.
- Don't use a gradient on a button, text, icon or section background.
- Don't introduce a colour that is not a token.
- Don't use a second accent hue or a status colour as decoration.
- Don't use weight 700 or larger for headings.
- Don't nest a card inside a card.
- Don't use the same spacing value everywhere.
- Don't swap the brand face for Inter or Roboto.
- Don't write "Something went wrong", "Lorem ipsum", "John Doe" or "Click here".
- Don't animate anything at rest; don't bounce or scale on hover.
- Don't use an em dash or a marketing adjective in UI copy.
- Don't put an icon-only button without an accessible name and a tooltip.
