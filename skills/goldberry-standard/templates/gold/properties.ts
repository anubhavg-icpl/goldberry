// goldberry template: adapt every [...] bracket; delete this comment when done
//
// Bombadil properties compiled from gold/STANDARD.md. Each export names the rule
// it enforces. Bombadil generates the sessions, tenants and timings; we only state
// what must hold for all of them.
//
// Commands
//   npm i -D @antithesishq/bombadil@0.8.1
//   bombadil browser test --headless --time-limit 5m --exit-on-violation --output-path gold/runs/<id>/bombadil.bin --output-path-overwrite http://localhost:5173 gold/properties.ts
//   bombadil trace gold/runs/<id>/bombadil.bin --json      # one JSON object per state
//   - Runs forever without --time-limit. Exit 2 = property violations, 1 = error.
//   - Needs Chrome on PATH (or CHROME=...). Bundled for linux-x64, linux-arm64 and
//     Apple Silicon only; skip Bombadil elsewhere.
//   - To share a signed-in Chrome: bombadil browser test-external --remote-debugger http://localhost:9222 http://localhost:5173 gold/properties.ts
// A confirmed violation becomes a pinned test in gold/tests before any fix (P6).
//
// NEVER run against production: Bombadil explores the UI and follows every control.
// Point it at a disposable local or preview build of tenant-a only.
//
// The app exposes hooks the properties read (adapt to your own):
//   <body data-role="admin|viewer" data-theme="light|dark" data-session="active|none">
//   [data-tenant-id] on every rendered record, [data-testid="kpi-value"] on KPI numbers.
import { always, eventually, now, not, extract, type Formula } from "@antithesishq/bombadil";
import { actions, weighted, registerCustomAction, getFingerprint, type ActionTemplate, type Point, type State } from "@antithesishq/bombadil/browser";
import type { ActionGenerator } from "@antithesishq/bombadil";
export * from "@antithesishq/bombadil/browser/defaults";

const TENANT = "tenant-a";
const DESTRUCTIVE = /\b(Delete|Isolate|Revoke)\b/;
const SECRET = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{12,}/;

// Live reads: a cell's `.current` is the value in the state a formula is evaluated on.
// `extract` must return JSON, so cells hold strings, numbers and string arrays.
const attr = (selector: string, name: string) =>
  extract((s: State) => Array.from(s.document.querySelectorAll(selector), (el) => el.getAttribute(name) ?? ""));
const count = (selector: string) => extract((s: State) => s.document.querySelectorAll(selector).length);
const texts = (selector: string) => extract((s: State) => Array.from(s.document.querySelectorAll(selector), (el) => el.textContent ?? ""));
const dataset = (key: string) => extract((s: State) => s.document.body?.dataset[key] ?? "");
const onLogin = extract((s: State) => s.window.location.pathname.startsWith("/login"));
const viewportWidth = extract((s: State) => s.window.innerWidth);
const scrollWidth = extract((s: State) => s.document.documentElement.scrollWidth);
const outerHtml = extract((s: State) => s.document.documentElement.outerHTML);
const kpiValues = extract((s: State) =>
  Array.from(s.document.querySelectorAll('[data-testid="kpi-value"]'), (el) =>
    Number((el.textContent ?? "").replace(/[^\d.-]/g, "")),
  ),
);

// --- INV-003 ---------------------------------------------------------------------
/** INV-003: for every role without write permission no destructive control is rendered. */
export const readOnlyRoleSeesNoDestructiveActions: Formula = always(() =>
  not(() => dataset("role").current === "viewer" && texts("button, a").current.some((t) => DESTRUCTIVE.test(t))),
);

// --- INV-004 ---------------------------------------------------------------------
/** INV-004: every [data-tenant-id] in the DOM equals the signed-in tenant. */
export const noCrossTenantLeak: Formula = always(
  () => dataset("tenant").current === TENANT && attr("[data-tenant-id]", "data-tenant-id").current.every((id) => id === TENANT),
);

// --- INV-005 ---------------------------------------------------------------------
/** INV-005: no token or API key pattern occurs anywhere in the DOM. */
export const noSecretsInDom: Formula = always(() => !SECRET.test(outerHtml.current));

// --- INV-006 ---------------------------------------------------------------------
/** INV-006: whenever a loading indicator is shown it is gone within 3 seconds. */
export const loadingStatesResolve: Formula = always(() =>
  now(() => count('[role="progressbar"]').current > 0)
    .implies(eventually(() => count('[role="progressbar"]').current === 0).within(3, "seconds")),
);

// --- INV-008 ---------------------------------------------------------------------
/** INV-008: whenever an error banner is shown it clears within 30 seconds. */
export const errorBannersClear: Formula = always(() =>
  now(() => count('[role="alert"]').current > 0)
    .implies(eventually(() => count('[role="alert"]').current === 0).within(30, "seconds")),
);

// --- EXP-004 ---------------------------------------------------------------------
/** EXP-004: every rendered KPI value is a whole number >= 0. */
export const noNegativeCounts: Formula = always(() => kpiValues.current.every((n) => Number.isInteger(n) && n >= 0));

// --- DES-001 ---------------------------------------------------------------------
/** DES-001: every destructive row control names its target (at least two words). */
export const rowActionsHaveNames: Formula = always(() =>
  texts("tbody tr button, tbody tr a").current.filter((t) => DESTRUCTIVE.test(t)).every((t) => t.trim().split(/\s+/).length >= 2),
);

// --- DES-005 ---------------------------------------------------------------------
/** DES-005: no document scrolls horizontally at 390, 768 or 1440 px. */
export const tablesFitViewport: Formula = always(
  () => ![390, 768, 1440].includes(viewportWidth.current) || scrollWidth.current <= viewportWidth.current,
);

// --- DES-003 ---------------------------------------------------------------------
/** DES-003: in the dark theme no element is flagged by the contrast check (gold/tests/acceptance.spec.ts#AX-024 marks failures). */
export const darkModeContrast: Formula = always(() => dataset("theme").current !== "dark" || count(".contrast-failure").current === 0);

// --- SEC-001 ---------------------------------------------------------------------
/** SEC-001: without a session the user is on /login within 2 seconds and no table row is rendered. */
export const expiredSessionLandsOnLogin: Formula = always(() =>
  now(() => dataset("session").current === "none")
    .implies(eventually(() => onLogin.current && count("tbody tr").current === 0).within(2, "seconds")),
);

// --- action generators -------------------------------------------------------------
// Same weights as the defaults' navigation; export it to narrow a run to navigation only.
export const navigation: ActionGenerator<ActionTemplate> = weighted([
  [10, "Back"],
  [1, "Forward"],
  [1, "Reload"],
]);

// Index of the first destructive row action; -1 when the page has none.
const firstDestructiveIndex = extract((s: State) =>
  Array.from(s.document.querySelectorAll("tbody tr button")).findIndex((b) => DESTRUCTIVE.test(b.textContent ?? "")),
);

// A custom action: the handler runs in the page with the live Document and Window.
const clickRowAction = registerCustomAction("clickRowAction", async (document, _window, index: number) => {
  Array.from(document.querySelectorAll<HTMLButtonElement>("tbody tr button"))[index]?.click();
});

/** Only an admin opens row actions; the read-only role has none to open (INV-003). */
export const rowActions: ActionGenerator<ActionTemplate> = actions(() => {
  const index = firstDestructiveIndex.current;
  return dataset("role").current === "admin" && index >= 0 ? [clickRowAction(index)] : [];
});
