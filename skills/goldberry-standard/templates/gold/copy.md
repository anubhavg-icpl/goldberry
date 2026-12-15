<!-- goldberry template: adapt every [...] bracket; delete this comment when done -->

# Northwind Console: UX wording rules

Voice: plain, specific, calm. Say what happened, why, and what to do next. Never blame the user.

## Rules

1. Errors name the thing that failed, the cause when known, and one next step.
2. Empty states say what the list is for and, when allowed, how to add the first item.
3. Confirmations name the exact target and the consequence; the button is the verb.
4. Buttons are verbs in sentence case: "Save changes", never "OK" or "Click here".
5. Tooltips add information; they never repeat the label.
6. Validation messages name the field and the fix.
7. Destructive actions use the verb plus the object: "Delete policy 'Block admin login'".
8. Loading text is specific: "Loading alerts", never "Loading..." alone.
9. Permission copy says what is missing, not "Access denied" alone.
10. Session copy explains the redirect and keeps the user's place.
11. 404 copy offers one clear way back.
12. Success toasts say what changed, in the past tense, without exclamation marks.
13. No emoji, no exclamation marks, no ALL CAPS outside table headers.
14. A confirmation's title is the action plus the object: "Delete policy 'Block admin login'", never "Are you sure?" or "Confirm?" (`slop.are-you-sure`, `slop.vague-label`).
15. Buttons are verb plus object: "Save changes", "Delete policy", "Cancel". Never "Yes", "No" or "OK".
16. Every empty state is one of five kinds, and says which it is: first use (what belongs here, how to add the first item), no results (nothing exists for this query), filters (something exists, the filters hide it, offer "Clear filters"), permissions (what role is needed), failure (what failed, retry).

## Empty states
| Kind | Example |
| --- | --- |
| First use | No alerts yet. Alerts appear here when a policy matches an endpoint. |
| No results | No alert matches "cpu-prod-9". Check the spelling. |
| Filters | No alerts match these filters. Clear the filters to see all alerts. |
| Permissions | The viewer role can't see policies. Ask a workspace admin for the admin role. |
| Failure | We couldn't load alerts. Check your connection and try again. |

## Bad to good

| Situation | Bad | Good |
| --- | --- | --- |
| Error (list) | Something went wrong | We couldn't load alerts. Check your connection and try again. |
| Error (form) | Invalid input | Display name is required. Enter up to 60 characters. |
| Empty state | No data | No alerts yet. Alerts appear here when a policy matches an endpoint. |
| Empty state (filtered) | No results | No alerts match these filters. Clear the filters to see all alerts. |
| Confirmation | Are you sure? | Isolate endpoint `db-primary.tenant-a`? It stops answering checks until you release it. |
| Confirmation (delete) | Confirm? | Delete policy "Block admin login"? This cannot be undone. |
| Button | OK | Save changes |
| Button (destructive) | Yes | Delete policy |
| Tooltip (repeat) | Settings | Workspace name, session length and notification defaults |
| Validation | Error | Email must include an "@" and a domain, e.g. analyst@northwind.test |
| Destructive (toast) | Done! | Policy "Block admin login" deleted. |
| Loading | Please wait... | Loading 2,431 alerts... |
| Permission | Access denied | The viewer role can't change policies. Ask a workspace admin for the admin role. |
| Session expiry | Session error | Your session expired after 30 minutes of inactivity. Sign in and we take you back to Alerts. |
| 404 | Error 404 | Page not found. The page may have moved or the link is wrong. Back to dashboard |
| Success toast | Success! | Alert rule "CPU above 90%" saved. |
