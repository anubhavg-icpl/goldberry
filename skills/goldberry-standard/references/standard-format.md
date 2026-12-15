# STANDARD.md format (`gold/STANDARD.md`)

STANDARD.md is the human-approved rulebook. It is written in plain English; each rule says whether a machine judges it (`Compiled:`) or a person must (`Manual:`). It is a protected file: a change that edits both it and app code is rejected by the guard stage of `node gold/scripts/check.mjs`.

## File shape

```markdown
# UI Gold Standard: <Product>

One paragraph: what the product is and what "good" means here, in the four pillars:
intuitive, responsive, production-ready, enterprise-grade, and never machine-made.

## Invariants
- INV-001 …
  - Compiled: gold/properties.ts#noSecretsInDom
- INV-002 …
  - Manual: …

## Experience
- EXP-001 …
  - Compiled: gold/tests/login.spec.ts#AX-003 and gold/tests/session.spec.ts#AX-014

## Design
- DES-001 …
  - Compiled: gold/tests/layout.spec.ts#AX-020

## Security
- SEC-001 …
  - Compiled: gold/properties.ts#tenantIsolation and gold/tests/tenants.spec.ts#AX-011
  - Assumes: the viewer role exists in every tenant - checked by gold/tests/roles.spec.ts#AX-010

## Decisions
- DES-004 (2026-10-02): focus ring is the `ring-focus` token, 2 px; rejected: the brand's 3 px outline, which breaks the dense-table layout.
```

Four rule sections, in this order, each a bullet list, then an optional `## Decisions`: a bullet list with one line per hard-to-reverse decision (`decision-protocol.md` says when a decision earns a line). `trace` reads the four rule sections only.

## ID scheme

| Prefix | Section | Kind of rule | Typical check |
|---|---|---|---|
| `INV-###` | Invariants | Must hold at every moment on every page (Bombadil properties) | `gold/properties.ts#<exportedName>` |
| `EXP-###` | Experience | An observable result of a user action | `gold/tests/<file>.spec.ts#AX-###` |
| `DES-###` | Design | A visual or layout rule | `gold/tests/<file>.spec.ts#AX-###` |
| `SEC-###` | Security | Auth, role, tenant and secret handling at the UI | properties and/or tests |

- Three digits, zero-padded, never reused, never renumbered. A withdrawn rule is deleted in a human-approved MR.
- One ID, one sentence, one check. Do not merge two rules under one ID.

## Each rule

Line 1: `- <ID>: <sentence>`. Universally quantified: start with "Every", "Never", "Within", "On every", "All", "No".

Line 2 (indented one level), exactly one of:
- `- Compiled: gold/properties.ts#<exportedName>` (one or more, comma separated, or `and`)
- `- Compiled: gold/tests/<file>.spec.ts#AX-###` (the test whose title contains that AX id)
- `- Manual: <why a machine cannot check it>` (for example "Manual: requires judging whether the empty state wording is understandable")
- `- needs-decision: <question> (ask: <role>; recommended: <answer>; why it matters: <one line>)` while the rule is ambiguous; a rule in this state blocks generation (P5). `ask:` names the decider: the requester, or a role not in the room.

Line 3 (optional, indented one level): `- Assumes: <statement> - checked by <AX-001 | property#name | Manual: <why>>`. It ties an assumption the rule rests on to the check that would expose it. An `Assumes:` line without `checked by` is `trace.assumption-unchecked` (warn).

A rule with no second line is flagged `trace.standard-uncompiled`. A rule whose `Compiled:` line names an export or AX id that does not exist fails the same check.

## How to phrase a rule

- Observable, not internal: "Every list shows a designed empty state within 1 second of loading an empty result" is checkable; "Empty states should be nice" is not.
- One reading only. If two people could test it differently, it is `needs-decision`.
- With a number where time or size matters: "Within 3 seconds", "At least 24×24 CSS px".
- Naming the place: "On the user list page", "In every modal", "For every non-GET action".
- Never "should", "ideally", "where possible". Use "Every", "Never", "Within".

## Writing Compiled lines honestly

- Compile to a property (`gold/properties.ts`) when the rule must hold on every page at every moment: no secrets in the DOM, tenant isolation, no console errors.
- Compile to a test (`gold/tests/*.spec.ts`) when the rule is the observable result of a flow: wrong password shows an error.
- Mark `Manual:` when the judgement needs a human: tone of copy, brand fit, illustration quality. Vision review may flag these but never passes them (P1).
- If you cannot state a rule as a deterministic check, do not compile it half-way. Mark it Manual.

## Twenty worked rule examples

Invariants
- INV-001: Every page keeps all secrets out of the DOM; no element, attribute, script or inline style ever contains a token, session id, password or API key value.
  - Compiled: gold/properties.ts#noSecretsInDom
- INV-002: Every page renders only the signed-in tenant's data; no response body, attribute or visible text from another tenant id ever appears.
  - Compiled: gold/properties.ts#tenantIsolation and gold/tests/tenants.spec.ts#AX-011
- INV-003: Every list, counter and badge shows a number greater than or equal to zero; no negative count is ever rendered.
  - Compiled: gold/properties.ts#noNegativeCounts
- INV-004: Every loading indicator is replaced by content, an empty state or an error within 10 seconds.
  - Compiled: gold/properties.ts#loadingAlwaysResolves
- INV-005: No uncaught exception, unhandled rejection or console error is ever raised on any page in the manifest.
  - Compiled: gold/properties.ts#noConsoleErrors

Experience
- EXP-001: A wrong password on the login page shows an error message within 2 seconds that names no existing user.
  - Compiled: gold/tests/login.spec.ts#AX-001
- EXP-002: Every destructive action asks for confirmation that names the target before it runs, and never runs on a single click.
  - Compiled: gold/tests/users.spec.ts#AX-005
- EXP-003: Every error banner is replaced by a success message or disappears within 5 seconds of the cause being fixed.
  - Compiled: gold/tests/errors.spec.ts#AX-008
- EXP-004: Every form validates a field when focus leaves it and summarises all remaining errors on submit.
  - Compiled: gold/tests/forms.spec.ts#AX-012
- EXP-005: Every click produces visible feedback within 100 milliseconds and a progress indicator after 1 second.
  - Compiled: gold/tests/feedback.spec.ts#AX-015
- EXP-006: An expired session always returns the user to the login page and never shows a partial page.
  - Compiled: gold/tests/session.spec.ts#AX-007
- EXP-007: On every list page, the empty state explains what belongs there and names the action to add the first item.
  - Manual: needs a human to judge whether the explanation is understandable

Design
- DES-001: Every page fits the viewport at 390, 1024 and 1440 pixels wide with no horizontal page scroll.
  - Compiled: gold/tests/layout.spec.ts#AX-020
- DES-002: Every page has exactly one level-one heading whose text names the page.
  - Compiled: gold/tests/headings.spec.ts#AX-021
- DES-003: Every table never overflows its container and scrolls horizontally inside it when its content is wider than the container.
  - Compiled: gold/properties.ts#tablesFitViewport
- DES-004: No text on any page is smaller than 12 pixels.
  - Compiled: gold/tests/layout.spec.ts#AX-023
- DES-005: Every focused control shows a visible focus ring and is never covered by a sticky header or overlay.
  - Manual: the visible-ring part is testable; "not covered" needs a person on complex layouts

Security
- SEC-001: Every destructive control is absent, not merely disabled, for a role without the matching permission.
  - Compiled: gold/properties.ts#roleGatedDestructiveControls and gold/tests/roles.spec.ts#AX-010
- SEC-002: No link, form or fetch on any page targets a host outside the product's own origin.
  - Compiled: gold/properties.ts#noCrossOriginNavigation
- SEC-003: A signed-in user of tenant A who requests tenant B's resource id by URL never sees tenant B's data.
  - Compiled: gold/tests/tenants.spec.ts#AX-011
- SEC-004: Every session expires and returns to login without displaying cached data from the previous session.
  - Compiled: gold/tests/session.spec.ts#AX-007
- SEC-005: Every audit event for a destructive action is visible to the admin on the audit page within 5 seconds of the action.
  - Manual: the audit backend is outside the UI; a human verifies the event appears

## Approval

The standard is approved only when the MR that adds or changes the `gold/` files is merged with CODEOWNERS sign-off. Until then every file carries the status "draft: awaiting human approval" at the top. The agent never writes "approved".
