# Unit cases and experiments

## Part A: UNIT CASES (component unit tests)

### The rule

Every component listed as an H3 under the `## Components` section of `gold/DESIGN.md` gets one unit-test file under `gold/unit/` named after it. The `trace` check enforces it: `trace.component-without-unit-test` (error) names the component and the expected file name.

| DESIGN.md H3 | Unit file |
|---|---|
| `### Button` | `gold/unit/button.test.tsx` |
| `### Data Table` | `gold/unit/data-table.test.tsx` |
| `### Status Badge` | `gold/unit/status-badge.test.tsx` |

The file name is the H3 title in kebab-case. Vue uses `.test.ts` with `@vue/test-utils`, Angular `*.spec.ts` with `TestBed`, Svelte `*.test.ts` with `@testing-library/svelte`; the table shows the React default.

### What each unit case tests

Behaviour, never implementation: no CSS class names, no internal state, no DOM snapshot as the only assertion. For every state the component declares (default, hover, active, focus-visible, disabled, loading, empty, error), at minimum:

1. **Render**: the component renders its declared role with an accessible name.
2. **Accessible name**: `getByRole(role, { name })` finds it; icon-only variants take the name from the label prop.
3. **Keyboard**: reachable with Tab, operable with Enter/Space (buttons) or arrows (menus, tabs).
4. **Disabled**: `aria-disabled="true"` or `disabled`; no handler fires.
5. **Loading**: `role="progressbar"` or `aria-busy="true"`; the label still names the operation.
6. **Empty**: the empty variant renders the designed empty text and its action.
7. **Error**: the error variant links the message with `aria-describedby` and sets `aria-invalid`.

Plus one case per `gold/copy.md` rule the component can break.

### Query order

`getByRole` ("your top preference for just about everything") > `getByLabelText` (for forms) > `getByText` > `getByTestId` ("only recommended for cases where you can't match by role or text"). A placeholder is not a label. A test that needs `getByTestId` to find a control is a finding about the component, not a reason to use the id.

Anti-patterns that fail review: `container.querySelector`, snapshot-only tests, `waitFor` around a synchronous assertion, asserting on a mock instead of the DOM, `fireEvent` where `userEvent` models the real path, assertions on internal state.

### Stack

- React: Vitest (jsdom) + `@testing-library/react` + `@testing-library/user-event` + `vitest-axe`. `vitest-axe` does not work under Happy DOM; and jsdom has no layout or colour engine, so unit-level axe is structural only (names, roles, ARIA validity, duplicate ids). Contrast runs in the browser.
- Projects on Storybook 11: `npx storybook add @storybook/addon-vitest` (tests in a real browser, coverage, accessibility and visual test add-ons). `@storybook/test-runner` is no longer supported from Storybook 11.
- Projects on Jest + Testing Library: keep Jest; the command is what matters.
- Playwright Component Testing's `-ct-*` packages have been removed; the docs now describe a "gallery contract" (if your dev server can render it, you can test it) for React and Vue.

```ts
// gold/unit/button.test.tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { Button } from "../../src/components/button"; // path from the DESIGN.md component inventory

test("Button: renders an accessible name and has no axe violations", async () => {
  const { container } = render(<Button>Save changes</Button>);
  expect(screen.getByRole("button", { name: "Save changes" })).toBeVisible();
  expect(await axe(container)).toHaveNoViolations();
});

test("Button: is operable from the keyboard", async () => {
  const onClick = vi.fn();
  render(<Button onClick={onClick}>Save changes</Button>);
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  expect(onClick).toHaveBeenCalledOnce();
});

test("Button: disabled announces itself and does not fire", async () => {
  const onClick = vi.fn();
  render(<Button disabled onClick={onClick}>Save changes</Button>);
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  expect(onClick).not.toHaveBeenCalled();
});

test("Button: loading keeps the label and reports progress", () => {
  render(<Button loading>Save changes</Button>);
  expect(screen.getByRole("button", { name: /Save changes/ })).toHaveAttribute("aria-busy", "true");
});
```

### How they run

`gold/manifest.json` names the commands under `settings.tests`:

```json
"tests": {
  "unitCommand": "npx vitest run --dir gold/unit",
  "playwrightCommand": "npx playwright test --config gold/playwright.config.ts"
}
```

Both run inside the `tests` check of every frame (`node gold/scripts/check.mjs --level standard|full`, `--only tests`, and `frame.mjs`). A failing unit case is `tests.unit-failed`, a failing acceptance test `tests.playwright-failed` (severity error, file in `fix`). `playwrightCommand` may be `null` for a project that keeps only unit tests. The report's Coverage table lists "components unit-tested" as the share of DESIGN.md components with a green unit file.

Unit cases are protected: never edited in the same change as app code (guard).

## Part B: EXPERIMENTS (A/B and A/B/C)

- **A/B**: two variants of one change; A is the current UI (control), B the candidate.
- **A/B/C** (or more): several variants of one element, or a multivariate design where each element varies independently and every combination is a variant (industry usage; PostHog calls these "multivariate flags").

### Manifest block (`gold/manifest.json`)

```json
"experiments": [
  { "flag": "pricing-layout", "variants": ["A", "B", "C"], "param": "gbxp", "header": "X-Experiment" }
]
```

### The variant override is part of the standard

No feature-flag tool that LaunchDarkly, GrowthBook, Unleash, Flipt or Flagsmith documents has a verified browser-test override; only PostHog (`overrideFeatureFlags()` in the web SDK), Statsig (`LocalOverrideAdapter`) and Optimizely (`setForcedDecision`) do. So the standard requires the app to ship a **test-only variant override**:

- The flag provider reads `?gbxp=<flag>:<variant>` and the optional header from `experiments[].param`/`header` and forces that variant.
- It is compiled out or disabled in production builds: dev and staging only.
- It exposes the applied variant (for example on `window.__goldberryVariants`) so a test can prove the variant was active before asserting on the UI.
- Without it, experiments have no parity evidence and the experiment rule blocks launch.

### Applying a variant

`node gold/scripts/check.mjs --experiments <flag>` and `node gold/scripts/diff.mjs --experiments <flag>` visit every manifest page and endpoint once per variant with:

- `?gbxp=<flag>:<variant>` appended to the URL (the `param` name),
- the optional header with the value `<flag>:<variant>`,
- and, for the test commands, the environment variables `GOLDBERRY_VARIANT=<variant>`, `GOLDBERRY_EXPERIMENT_FLAG=<flag>`, `GOLDBERRY_EXPERIMENT_VARIANT=<variant>`.

`--experiments all` means every flag in the manifest. `node gold/scripts/frame.mjs --experiments all` runs the full frame once per variant.

### What is checked

- `check.mjs --experiments <flag>` re-runs `a11y`, `tests` (unit and acceptance) and `slop` per variant and fails with `exp.parity-failed` when a variant fails a check the control passes.
- `diff.mjs --experiments <flag>` diffs baseline against candidate per variant and lists each variant's visual delta as `exp.delta` (review item, severity warn).
- A frame's report Coverage table is produced per variant.

### Rules

- Every variant must pass the same acceptance, a11y, unit and slop checks as the control.
- A variant never ships without parity.
- Write the experiment's purpose and guardrail metrics before launch, in the MR that adds the flag: hypothesis, primary metric, guardrails (error rate, task completion, a11y, performance) that would abort it.
- The decision uses a fixed sample size computed from baseline, minimum detectable effect, α 0.05 and power 0.8; no peeking before the end; an allocation that differs from the plan beyond chance (sample ratio mismatch) voids the run; run for at least one to two weeks to see past novelty. These are textbook rules, not verified against a primary source today.
- Every flag has an owner, a safe default and a removal ticket.
- The loser variants and the flag are removed after the decision (flag debt).
- "Temporary" experiment UI is never exempt from the standard.
- Never send non-GET requests on a host outside `settings.safeHosts`; never run experiments against production data.

### Finding ids

| Rule | Severity | Meaning |
|---|---|---|
| `exp.parity-failed` | error | A variant fails a check the control passes |
| `exp.delta` | warn | Per-variant visual delta, for review |

When the project uses Statsig or Mixpanel for the experiment (Cursor plugins `/add-plugin statsig`, `/add-plugin mixpanel`; tool names must be discovered at runtime), the decision numbers come from there; the parity evidence still comes from the scripts above.
