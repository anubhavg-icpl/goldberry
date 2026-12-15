<!-- goldberry template: adapt every [...] bracket; delete this comment when done -->

# Northwind Console: UI standard

The rules every screen of the console is judged against, written to hold for every
page, every role and every theme. Each rule is one bullet; the indented line says
what enforces it. Tools judge on every run; a human approved these rules once (P2).

Status legend:
- `Compiled:` gold/properties.ts#\<name\> (Bombadil property) and/or gold/tests/\<file>.spec.ts#AX-### (test whose title contains the id) enforces the rule on every run.
- `Compiled: <check id>` a finding id of gold/scripts/check.mjs or diff.mjs enforces it.
- `Manual:` no deterministic check exists yet; the reason is given and a human verifies.
- `needs-decision` an ambiguous rule blocks generation until a human decides (P5).

Pillars: intuitive, responsive, production-ready, enterprise-grade.

## Invariants

- INV-001: Every sign-in with valid credentials reaches the dashboard.
  - Compiled: gold/tests/acceptance.spec.ts#AX-001
- INV-002: Every failed sign-in shows an error that names the cause and never a generic "something went wrong".
  - Compiled: gold/tests/acceptance.spec.ts#AX-002
- INV-003: Every control that changes, deletes or revokes data is absent from the DOM for every role without the write permission.
  - Compiled: gold/properties.ts#readOnlyRoleSeesNoDestructiveActions and gold/tests/acceptance.spec.ts#AX-004
- INV-004: Every rendered record belongs to the signed-in tenant; no other tenant's id ever reaches the DOM.
  - Compiled: gold/properties.ts#noCrossTenantLeak and gold/tests/tenant-isolation.spec.ts#AX-005
- INV-005: No credential (token, key, password) is ever rendered into the DOM.
  - Compiled: gold/properties.ts#noSecretsInDom and gold/tests/tenant-isolation.spec.ts#AX-006
- INV-006: Every list reaches data, an empty state or an error state within 3 s, and every progress indicator disappears (feedback within 1 s or a progress indicator, always).
  - Compiled: gold/properties.ts#loadingStatesResolve and gold/tests/acceptance.spec.ts#AX-007
- INV-007: Every empty list shows an empty state that says what the list is for.
  - Compiled: gold/tests/acceptance.spec.ts#AX-008
- INV-008: Every error state says what failed, why, and the next step, and clears within 2 s of a successful retry.
  - Compiled: gold/properties.ts#errorBannersClear and gold/tests/acceptance.spec.ts#AX-009

## Experience

- EXP-001: Every filter changes the visible rows within 3 s of being changed.
  - Compiled: gold/tests/acceptance.spec.ts#AX-010
- EXP-002: Every destructive action opens a confirmation that names the exact target (intuitive).
  - Compiled: gold/tests/acceptance.spec.ts#AX-011
- EXP-003: Every toast disappears within 6 s without user action.
  - Compiled: gold/tests/acceptance.spec.ts#AX-012
- EXP-004: Every dashboard shows exactly 4 KPI tiles whose counts are whole numbers >= 0.
  - Compiled: gold/properties.ts#noNegativeCounts and gold/tests/acceptance.spec.ts#AX-015
- EXP-005: Every form validates before it saves and names the invalid field in the message.
  - Compiled: gold/tests/acceptance.spec.ts#AX-016
- EXP-006: Every page sets a document title of the form "<Page> · Northwind Console".
  - Compiled: gold/tests/acceptance.spec.ts#AX-018
- EXP-007: Every view has exactly one primary action (intuitive).
  - Manual: "primary" is a visual hierarchy judgement; the frozen dashboard baseline is the reference a reviewer compares against
- EXP-008: Every control has a visible label; no icon-only control exists (intuitive).
  - Compiled: a11y.axe.label, a11y.axe.button-name, a11y.axe.link-name (a11y stage; accepted findings in gold/baselines/a11y-known.json)
- EXP-009: Every flow is operable with the keyboard alone in DOM order (enterprise-grade).
  - Compiled: gold/tests/acceptance.spec.ts#AX-022
- EXP-010: Every 404 page offers a way back to the dashboard.
  - Compiled: gold/tests/acceptance.spec.ts#AX-019
- EXP-011: Every page reaches LCP within 2.5 s in the lab estimate on a desktop profile; the thresholds stand for field p75 metrics (production-ready).
  - Compiled: perf.lcp-budget
- EXP-012: Every page keeps CLS below 0.1 in the lab estimate during load; the threshold stands for the field p75 metric (production-ready).
  - Compiled: perf.cls-budget and gold/ACCEPTANCE.md#AX-025
- EXP-013: Every experiment variant, forced through the app-side test-only override (`gbxp=<flag>:<variant>`, optional header; disabled in production, dev and staging only), passes the same checks as the control (parity).
  - Compiled: exp.parity-failed and gold/tests/acceptance.spec.ts#AX-023

## Design

- DES-001: Every row action has an accessible name that includes its target.
  - Compiled: gold/properties.ts#rowActionsHaveNames and a11y.axe.button-name, a11y.axe.icon-button-name (a11y stage; accepted findings in gold/baselines/a11y-known.json)
- DES-002: Every page follows the app shell (240 px sidebar, 24 px gutters, 1440 px content max).
  - Compiled: gold/tests/visual.spec.ts#AX-015
- DES-003: Every surface keeps body text contrast >= 4.5:1 in the dark theme.
  - Compiled: gold/properties.ts#darkModeContrast
- DES-004: Every colour, spacing and type value comes from the tokens file; no raw values in components.
  - Manual: enforced by `node gold/scripts/check.mjs --only slop` (rule raw-color) once settings.slop.tokensFile points at the tokens; no test can prove intent
- DES-005: No page overflows horizontally at 390, 768 or 1440 px (responsive).
  - Compiled: diff.page.horizontal-overflow, diff.page.worst-overflow, diff.page.worst-clipped and gold/tests/acceptance.spec.ts#AX-021
- DES-006: Every table renders 10,000 rows without layout shift once the first rows are visible (enterprise-grade).
  - Manual: needs the 10k fixture and a throttled trace (see AX-025); compile after the fixture exists
- DES-007: Every page laid out right-to-left keeps the same overflow limits (enterprise-grade).
  - Manual: no RTL fixture exists in the test environment; add `?dir=rtl` and compile into gold/tests/acceptance.spec.ts
- DES-008: Every component in DESIGN.md `## Components` has a unit test file of the same name (production-ready).
  - Compiled: trace.component-without-unit-test
- DES-009: Every page keeps interactive controls at a 3:1 non-text contrast in the dark theme.
  - Manual: no automated non-text contrast rule is wired in (see AX-026)
- DES-010: Every animation loop pauses when off-screen and when the tab is hidden, and runs at reduced-motion durations under prefers-reduced-motion; no state updates happen inside requestAnimationFrame (production-ready).
  - Compiled: phase.missing-reduced-motion, phase.setstate-in-raf

## Security

- SEC-001: Every request without a valid session redirects to /login and renders no partial data.
  - Compiled: gold/properties.ts#expiredSessionLandsOnLogin and gold/tests/acceptance.spec.ts#AX-017
- SEC-002: Every list endpoint returns 200 with `{ items, nextCursor }` for its roles, 401 signed out and 403 for any other role.
  - Compiled: gold/tests/api.spec.ts#AX-007
- SEC-003: Every endpoint enforces tenant scoping on the server; a request never returns another tenant's records even with a crafted id.
  - Compiled: gold/tests/tenant-isolation.spec.ts#AX-005
- SEC-004: After sign-out no personal data of the user remains in the DOM or local storage (enterprise-grade).
  - Compiled: gold/tests/acceptance.spec.ts#AX-027

## Decisions
<!-- only decisions that are hard to reverse, surprising without context and the result of a real trade-off; one line each -->
- DES-002 (<YYYY-MM-DD>): [decision]; rejected: [the alternative].
