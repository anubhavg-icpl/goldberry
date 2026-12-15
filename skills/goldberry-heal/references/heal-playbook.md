# Heal playbook: failure signature -> repair

Scope: locator repair in `gold/tests/**` only. Priority: `getByRole` > `getByLabel` > `getByText` > `getByTestId` > CSS.

| # | Signature (error text) | Cause | Repair |
|---|---|---|---|
| 1 | `Error: strict mode violation: locator resolved to <n> elements` | The locator now matches several elements (list grew, repeated component). | Narrow by role+name: `getByRole('button', { name: 'Delete' })`; or scope to a row: `getByRole('row', { name: /Acme/ }).getByRole('button', { name: 'Delete' })`. Never `.first()` to silence it unless the test means "any". |
| 2 | `element is not visible` | Element exists but is hidden (collapsed section, `display:none`, off-screen tab). | Perform the user step first: `await getByRole('tab', { name: 'Advanced' }).click()`; or assert `toBeHidden()` if hidden is the new intended state (human decision when the assertion changes). |
| 3 | `waiting for locator(...)` / `locator resolved to nothing` | Selector or text changed. | Read the new DOM from the error excerpt; use `getByRole` with the new accessible name, or `getByTestId` when the project sets `data-testid`. |
| 4 | `getByText('Save')` resolved to 2 elements / ambiguous | Text now appears in a tooltip and the button. | Use `getByRole('button', { name: 'Save' })` — role disambiguates. |
| 5 | Changed accessible name (`expected 'Save' got 'Save changes'`) | Copy changed. | Update the name in the locator to the new text; the assertion on the name is a copy change -> regression/needs-decision unless the MR description says the copy changed. |
| 6 | `Frame locator` / element inside an iframe | Content moved into or out of an iframe. | `page.frameLocator('#widget').getByRole('button', { name: 'Pay' })`; if it moved out, drop the frameLocator. |
| 7 | `dialog` / element intercepted by a modal | A dialog now overlays the content. | `page.getByRole('dialog').getByRole('button', { name: 'Confirm' })`; dismiss the dialog before continuing. |
| 8 | `waiting for response` / `page.waitForResponse` timeout | Endpoint path or status changed. | Update the URL matcher in `waitForResponse` to the new endpoint; if the endpoint is gone, that is an API regression (`diff.api.*`), not a heal. |
| 9 | `networkidle` timeout / flaky | The page now keeps a connection open (polling, websocket). | Replace `waitForLoadState('networkidle')` with a specific waiter on the element or response the test needs. |
| 10 | `expect(received).toHaveCount(n)` mismatch on a list | List length changed (seed data or feature). | Out of scope unless the MR says the count changed; then the seed fixture or the expected count is a human change. |
| 11 | `snapshot` mismatch (`toHaveScreenshot`) | Visual change. | Not a locator repair: route to `../../goldberry-diff/SKILL.md`; `--update-snapshots` only on a frozen page after approval. |
| 12 | `getByLabel` resolved to nothing | Label text or `for`/`id` link changed. | `getByRole('textbox', { name: 'Email address' })` with the new label text; if the label is gone, that is an `a11y` regression. |

## DOM excerpt discipline

Read the error's DOM excerpt first; when it is not enough, look at the live page with agent-browser (skill section "agent-browser for healing"): `agent-browser open <url>`, `agent-browser snapshot -i` for role + name of every interactive element, `agent-browser eval "…"` for attributes (`data-testid`, `aria-label`, `id`, `for`), `agent-browser --cdp <port> open <url>` to attach to a browser that is already open.

The error output prints the matching (or nearest) DOM. Read it before writing attempt 2: pick the stable attribute (role + name, `data-testid`), not the generated class names (`css-1x2y3z`) or nth-child chains that break on the next refactor.

The ARIA snapshot assertion in current Playwright is `toMatchAriaSnapshot()` (`toHaveARIASnapshot()` does not exist). Never use Playwright's bundled healer (`npx playwright init-agents --loop=<agent>`) unedited: it may edit assertions and apply `test.fixme()`.

## What is never a repair

- `.only`, `.skip`, `.fixme`, `retries: n`, `force: true`, `timeout: 60000` to hide the problem.
- Editing an `expect(...)` value, a snapshot file, a fixture, or an acceptance example.
- A blanket `waitForTimeout(3000)`.
- Mixing the gold edit with app code in one MR.
