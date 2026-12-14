<!-- goldberry template: adapt every [...] bracket; delete this comment when done -->

# Northwind Console: acceptance examples

Written from the spec **before** implementation and read-only for the implementer (P3).
Format: one `## AX-###` block per example. `Automation:` names the enforcing test
(title contains the id), `manual:` with a reason, or `needs-decision:` with a question.
Every Then line is observable in the running app and time-bounded where relevant.
Example app: tenant `tenant-a`, admin `analyst@northwind.test`.

## AX-001: valid credentials reach the dashboard
- Given a user with the admin role whose account is active
- When they sign in with the correct email and password
- Then within 10 s the URL is the dashboard route and the heading "Dashboard" is visible
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-002: wrong password shows a specific error
- Given a registered email address
- When the user submits a wrong password
- Then within 5 s an alert containing the word "password" is shown and the URL stays on /login
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-003: expired session lands on login with no partial data
- Given a session token that the identity provider has expired
- When the user opens /alerts
- Then within 5 s the URL is /login and the page contains no table and no user name
- Automation: manual: a genuinely expired token must be issued by the real identity provider; a forged one proves nothing about server-side expiry

## AX-004: read-only role never sees Delete, Isolate or Revoke
- Given a user with only the viewer role
- When they open any page in the manifest
- Then no button or link named Delete, Isolate or Revoke exists in the DOM
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-005: another tenant's id never appears in the DOM
- Given a signed-in user of tenant-a
- When they open any page in the manifest
- Then every `[data-tenant-id]` attribute equals "tenant-a" within 1 s after network idle
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-006: tokens never appear in the DOM
- Given a signed-in session with an access token
- When they open any page in the manifest
- Then no JWT, API key or string from GOLDBERRY_KNOWN_SECRETS occurs in `document.documentElement.outerHTML`
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-007: alerts list loads within 3 s
- Given an admin on /alerts
- When the page is opened
- Then within 3 s the "Alerts" table is visible and no progress indicator remains
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-008: alerts list empty state
- Given the alerts API returns zero items
- When the admin opens /alerts
- Then within 3 s the heading "No alerts yet" is visible and no table is rendered
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-009: alerts error state shows what failed and the next step
- Given the alerts API answers 500
- When the admin opens /alerts
- Then within 3 s an alert says the alerts could not be loaded, suggests a next step, and offers a "Retry" button
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-010: filter changes the table
- Given the alerts table shows rows
- When the admin selects Status = Open
- Then within 3 s a request with `status=open` was sent and the rendered rows differ from before and all show "Open"
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-011: destructive action requires a confirmation naming the target
- Given an admin on /alerts
- When they activate "Isolate" on the first row
- Then within 1 s a dialog titled "Isolate endpoint" contains that row's first cell text and a Cancel button
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-012: toast disappears within 6 s
- Given an admin confirms the Isolate action
- When the request succeeds
- Then a status toast is visible and is hidden again within 6 s
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-013: table does not overflow the viewport at 390 px
- Given a 390 x 844 viewport
- When the admin opens /alerts
- Then `document.documentElement.scrollWidth` is <= 390 once the table is visible
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-014: dark theme keeps body text contrast >= 4.5:1
- Given the dark theme is active
- When any page in the manifest is opened
- Then every body text sample measures at least 4.5:1 against its surface
- Automation: manual: settings.capture.themes is ["light"] in this template; verify with a contrast meter on the real dark surfaces, then add "dark" and compile

## AX-015: dashboard shows 4 KPI tiles
- Given a user on the dashboard
- When the page is opened
- Then exactly 4 KPI tiles are visible, each with a whole non-negative count, and the page matches the approved baseline at 3 viewports
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-016: settings form validation
- Given an admin on /settings
- When they clear "Display name" and press "Save changes"
- Then within 1 s an alert says the display name is required and nothing is saved; after a valid name the alert is gone
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-017: session expires, redirect to login
- Given an admin with a loaded page
- When the session cookie is removed and they navigate to Users
- Then within 5 s the URL is /login and no table is rendered
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-018: page title is set
- Given any page in the manifest
- When it is opened
- Then `document.title` equals "<Page> · Northwind Console" within 1 s
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-019: 404 page has a way back
- Given an unknown URL
- When it is opened
- Then within 3 s the heading "Page not found" and a "Back to dashboard" link are visible and the link opens the dashboard
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-020: API never returns 5xx on the list endpoints
- Given a signed-in user of each allowed role and a signed-out client
- When every manifest endpoint is called with GET
- Then each allowed role gets 200 with `{ items: [] }`, a signed-out client gets 401 and every other role 403
- Automation: manual: "never 5xx" under real load and real data needs the production-like backend and a load profile; the test environment serves fixtures and cannot observe it

## AX-021: no horizontal scroll at 390 px on every manifest page
- Given a 390 x 844 viewport
- When each page in the manifest is opened and the network is idle
- Then `document.documentElement.scrollWidth` is <= 390 on every page
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-022: keyboard-only: Tab order on alerts reaches filter, table, row actions
- Given an admin on /alerts using only the keyboard
- When they press Tab repeatedly from the address bar
- Then the focus passes filter, table, row actions in DOM order within 12 presses, with no non-interactive stop in between
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-023: variant B of new-nav shows the same alerts list as control
- Given the experiment new-nav
- When /alerts is opened with `?gbxp=new-nav:B` and with the control
- Then both render at least one row and the row texts are identical
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-024: variant C of alert-layout keeps body text contrast >= 4.5:1
- Given the experiment alert-layout
- When /alerts is opened with `?gbxp=alert-layout:C` in the dark theme
- Then within 3 s every rendered text element measures a WCAG contrast ratio >= 4.5:1 against its background, computed from the browser's styles
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)

## AX-025: 10k alerts: first rows visible within 2 s and CLS < 0.1
- Given a tenant with 10,000 alerts and a 4x CPU-throttled desktop (lab estimate; LCP and CLS thresholds are field p75 metrics)
- When /alerts is opened cold
- Then the first 10 rows are visible within 2 s and the layout shift while they arrive is below 0.1
- Automation: manual: needs the 10k fixture served by the real API and a throttled, cold browser trace; `node gold/scripts/diff.mjs` reports CLS but the 10k dataset is not part of the test environment

## AX-026: dark theme: interactive controls keep 3:1 non-text contrast
- Given the dark theme is active
- When any form control or focus ring is inspected
- Then its boundary and focus indicator measure at least 3:1 against the adjacent surface
- Automation: manual: no automated non-text contrast check exists; use a contrast meter on the real dark surfaces until one is wired in

## AX-027: after logout no user PII remains in the DOM
- Given a signed-in admin whose name and email are rendered
- When they sign out from the account menu
- Then within 5 s the URL is /login and the name, email and tenant id occur nowhere in the DOM
- Automation: manual: the Northwind example ships without a Playwright suite; the behaviour is reviewed by hand (node gold/scripts/frame.mjs covers lint, a11y and the baseline diff)
