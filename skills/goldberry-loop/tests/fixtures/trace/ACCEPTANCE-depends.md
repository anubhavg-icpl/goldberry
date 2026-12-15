# Acceptance: dependency edges

## AX-001: a signed-in user opens the dashboard
- Automation: gold/tests/acceptance.spec.ts
- Depends: AX-002, AX-009

## AX-002: the session is restored
- Automation: gold/tests/acceptance.spec.ts
- Depends: AX-001

## AX-003: the list renders
- Automation: gold/tests/acceptance.spec.ts
- Depends: AX-002
