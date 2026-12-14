# Northwind Console: acceptance examples

## AX-001: valid credentials reach the dashboard
- Given a user with the admin role whose account is active
- When they sign in with the correct email and password
- Then within 10 s the URL is the dashboard route and the heading "Dashboard" is visible
- Automation: gold/tests/acceptance.spec.ts

## AX-002: the enforcing test exists but its title lacks the id
- Given a registered email address
- When the user submits a wrong password
- Then an alert containing the word "password" is shown
- Automation: gold/tests/acceptance.spec.ts

## AX-003: names a test file that does not exist
- Given a session token that the identity provider has expired
- When the user opens /alerts
- Then the URL is /login
- Automation: gold/tests/missing.spec.ts

### AX-004: read-only role never sees Delete
- Given a user with only the viewer role
- When they open any page in the manifest
- Then no button named Delete exists in the DOM
- Automation: gold/tests/roles.spec.ts

## AX-005: alerts error state shows what failed
- Given the alerts API answers 500
- When the admin opens /alerts
- Then an alert suggests a next step
- Automation: manual: needs the real 500 fixture

## AX-006: dark theme contrast
- Given the dark theme is active
- Then body text contrast is at least 4.5:1
- Automation: needs-decision: should dark become a supported theme this quarter?

## AX-007: table does not overflow
- Given a 390 x 844 viewport
- Then the table stays inside the viewport

## Notes

Not an example.
