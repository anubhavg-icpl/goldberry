# Northwind Console: UI standard

## Invariants

- INV-001: Every sign-in with valid credentials reaches the dashboard.
  - Compiled: gold/tests/acceptance.spec.ts#AX-001
- INV-002: Every list reaches an empty state.
  - Manual: "primary" is a visual judgement
- INV-003: Every error state clears after a retry.

## Experience

- EXP-001: Every filter changes the visible rows.
  - Compiled: gold/tests/acceptance.spec.ts#AX-010
- EXP-002: Every view has one primary action.
  - Manual: visual hierarchy

## Design

- DES-001: Every row action has an accessible name.
  - Compiled: trace.component-without-unit-test

## Security

- SEC-001: Every request without a session redirects to /login.
  - Manual: no deterministic check yet

## Appendix

- NOTE-001: Not a rule section.
- INV-099: A rule id outside its section is ignored.
