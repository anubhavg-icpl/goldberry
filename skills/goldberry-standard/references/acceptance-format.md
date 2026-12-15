# ACCEPTANCE.md format (`gold/ACCEPTANCE.md`)

Acceptance examples are written from the spec, routes and API contract BEFORE any test or implementation exists (P3). They are protected and read-only for whoever implements. They are the single source that `../../goldberry-generate/SKILL.md` compiles into tests.

## Each example

```markdown
## AX-001: <title written as an observable outcome>
- Given <state>
- When <action>
- Then <observable result, with a time bound where relevant>
- Depends: AX-001, AX-002        (optional)
- Automation: gold/tests/<file>.spec.ts
```

- The title is an outcome ("Wrong password shows an error and keeps the user signed out"), not a task ("Test login").
- `Given` names a state the manifest can produce: a page id, a role, a `states` entry, a fixture.
- `When` is one user action in user terms (click "Sign in", visit `/users/404`), not an implementation detail.
- `Then` is one or more lines that a test can assert with role/name locators, visible text, URL, or time.
- The last line is exactly one of:
  - `- Automation: gold/tests/<file>.spec.ts` — the enforcing test's title must contain the AX id. `trace.acceptance-unautomated` fails when this names a test that does not exist.
  - `- Automation: manual: <why it cannot be automated>` — a warning, accepted.
  - `- Automation: needs-decision: <the question for the human> (ask: <role>; recommended: <answer>; why it matters: <one line>)` — a warning, and it blocks generation (P5).
- Optional `- Depends: AX-###[, AX-###]`: this example cannot be generated until each listed example has a passing test (`../../goldberry-generate/SKILL.md` generates in that order). A cycle, or an id that does not exist, is `trace.acceptance-dependency-cycle` (error).

The trace rules that read this file: `trace.acceptance-unautomated` (error: an id names a test that does not exist), `trace.acceptance-no-automation` (warn: a missing `Automation:` line), `trace.needs-decision` (warn: a question is open; it blocks generation), `trace.acceptance-dependency-cycle` (error: a `Depends:` cycle or unknown id). Add an `Automation:` line to every example.

## How to write Then lines that compile

- One assertion per line. "Shows an error" → `Then an alert with text containing "password" is visible`.
- Include the negative half: "and the dashboard is not visible" / "and the URL is still `/login`".
- Time bound where a human would notice: "within 2 seconds".
- Name roles and pages by their manifest ids so the generator can wire fixtures.
- No implementation words: not "the API returns 401" but "the user is returned to the login page and sees a message that the session expired".
- Include the negative examples for every flow: wrong password, empty list, forbidden role, expired session, another tenant's id, already-taken value, network failure.
- One example per entry point of the page (link, menu item, shortcut, deep link, redirect); an entry point not reached is `unknown: entry point <name> not reached (<what blocked>)`.
- Interruptions are examples too: an animation that is interrupted mid-way ends in a defined state and never swallows the next click.

## Nine worked examples

### 1. Login (positive and negative)

```markdown
## AX-001: A valid sign-in lands the admin on the dashboard within 3 seconds
- Given the user is signed out and the login page is open
- When the user enters valid admin credentials and activates "Sign in"
- Then the dashboard page is visible within 3 seconds
- And the page heading contains "Dashboard"
- Automation: gold/tests/login.spec.ts
```

```markdown
## AX-002: A wrong password shows a specific error and keeps the user signed out
- Given the user is signed out and the login page is open
- When the user enters an existing user name with a wrong password and activates "Sign in"
- Then an alert is visible within 2 seconds whose text contains "incorrect"
- And the text does not reveal whether the user name or the password was wrong
- And the URL is still "/login"
- Automation: gold/tests/login.spec.ts
```

### 2. List (populated and empty)

```markdown
## AX-003: The users list shows the signed-in tenant's users with a count
- Given the admin is signed in and the users page has fixture "ten-users"
- When the users page opens
- Then a table is visible with exactly 10 body rows
- And the text "10 users" is visible
- And every row has an accessible row action named "Open <user name>"
- Automation: gold/tests/users-list.spec.ts
```

```markdown
## AX-004: The users list shows a designed empty state when the tenant has no users
- Given the admin is signed in and the users page is in state "empty"
- When the users page opens
- Then within 2 seconds a heading "No users yet" is visible
- And a button "Add user" is visible
- And the text "No data" is not visible
- Automation: gold/tests/users-list.spec.ts
```

### 3. Form (validation)

```markdown
## AX-012: The new-user form validates the email on blur and summarises errors on submit
- Given the admin is signed in and the "Add user" dialog is open
- When the user enters "not-an-email" in the "Email" field and moves focus to the next field
- Then a message "Enter a valid email address" is visible below the field
- When the user activates "Save" with the remaining required fields empty
- Then a summary is visible within 1 second that lists every empty required field by its label
- And no user is created
- Automation: gold/tests/user-form.spec.ts
```

### 4. Destructive action (confirmation and feedback)

```markdown
## AX-005: Deleting a user requires a confirmation that names the user
- Given the admin is signed in on the users page with fixture "ten-users"
- When the user activates "Delete user" on the row for "Ada Lovelace"
- Then a dialog is visible with the name "Delete user" whose text contains "Ada Lovelace"
- And the user row is still visible
- When the user activates "Delete" in the dialog
- Then the dialog closes within 2 seconds
- And a status message "Ada Lovelace deleted" is visible
- And the table shows exactly 9 body rows
- Automation: gold/tests/users-delete.spec.ts
```

### 5. Role gating

```markdown
## AX-010: A viewer never sees user-management controls
- Given a user with the viewer role is signed in
- When the settings page opens
- Then no link or button named "Add user", "Delete user" or "Edit role" is present in the page
- And when the user visits "/settings/users" directly
- Then within 3 seconds a page is shown stating that the user does not have access, or the dashboard
- And no user table is visible
- Automation: gold/tests/roles.spec.ts
```

### 6. Tenant isolation

```markdown
## AX-011: Tenant A cannot read tenant B's report by URL
- Given an admin of tenant "acme" is signed in
- When the user visits "/reports/<report id owned by tenant globex>"
- Then within 3 seconds a "Not found" or "Not allowed" message is visible
- And no report title, customer name or metric owned by tenant globex appears anywhere on the page
- And the page source contains no "globex" tenant identifier
- Automation: gold/tests/tenants.spec.ts
```

### 7. Expired session

```markdown
## AX-007: An expired session returns to login with no partial data
- Given the admin is signed in on the dashboard
- When the session is invalidated and the user activates "Reports"
- Then within 3 seconds the login page is visible with a message that the session expired
- And the URL starts with "/login"
- And no dashboard or report data, menu item for signed-in users, or cached name remains in the page
- Automation: gold/tests/session.spec.ts
```

### 8. Error copy

```markdown
## AX-008: A failed save explains what failed, why, and the next step
- Given the admin is signed in and the "Add user" dialog is open
- When the user submits an email that already exists and activates "Save"
- Then within 3 seconds an alert is visible
- And the alert text contains the word "user", the cause ("already exists") and a next step ("Use a different email")
- And the dialog stays open with every entered value preserved
- And the text "Something went wrong" is not visible
- Automation: gold/tests/user-form.spec.ts
```

### 9. Interrupted motion (with a dependency)

```markdown
## AX-024: A drawer closed mid-animation ends closed and does not swallow the next click
- Depends: AX-023
- Given the settings drawer is opening (its open animation just started)
- When the user activates "Close" at about 30% of the open duration
- Then within 1 second the drawer is closed and no dialog is visible
- And when the user activates the "Settings" menu item at about 70% of the original duration
- Then the drawer opens again within 1 second
- Automation: gold/tests/drawer.spec.ts
```

## Coverage

Every STANDARD rule that compiles to a test cites at least one AX id. Every page in the manifest has at least one example for its empty state and one for its failure state. The `report` command's Coverage table lists acceptance coverage per page.
