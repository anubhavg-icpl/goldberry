<!-- goldberry template: adapt every [...] bracket; delete this comment when done -->

# gold/unit: component unit cases

One file per component of DESIGN.md `## Components` (`### Button` -> `button.test.tsx`).
`goldberry check` runs them through `tests.unitCommand`; a failure is `tests.unit-failed`
and a component without a file is `trace.component-without-unit-test`. Every state the
DESIGN.md declares for the component has at least one test. Queries go through roles and
labels only; snapshots are never the sole assertion. `GOLDBERRY_VARIANT` is read through
`variant(flag)` so every experiment variant runs the same cases.

Import paths: components come from `[@/components/<Name>]`; adapt the bracket once.

## DevDependencies

React: `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, `@vitejs/plugin-react` (add `plugins: [react()]` to vitest.config.ts).
Svelte: `@testing-library/svelte`, `@testing-library/jest-dom`, `@testing-library/user-event`, `vitest`, `jsdom`.
Vue: `@testing-library/vue`, `@testing-library/jest-dom`, `@testing-library/user-event`, `vitest`, `jsdom`, `@vitejs/plugin-vue`.
Angular: `@testing-library/angular`, `@testing-library/user-event`, `vitest`, `jsdom`.
