// goldberry template: adapt every [...] bracket; delete this comment when done
//
// One test per acceptance example (gold/ACCEPTANCE.md). The test title must contain
// the AX id: the `trace` check joins them. Assertions come from the Then lines.
// A vision model or an agent never marks these passed: Playwright does (P1).
import { test, expect, type Page } from "@playwright/test";
import {
  APP_NAME,
  TENANT_ID,
  role,
  STATIC_PAGES,
  PAGES,
  SECRET_PATTERNS,
  KNOWN_SECRETS,
  dismiss,
  variantQuery,
} from "./helpers";

// Every example here is deterministic. The ARIA snapshot assertions use toMatchAriaSnapshot.
const admin = role("admin");
const viewer = role("viewer");

const heading = (name: string) => new RegExp(`${name} · ${APP_NAME}`);
const alertsUrl = () => `/alerts${variantQuery()}`;

test.use({ storageState: admin.storageState });

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } }); // signed out: no cookies, no storage

  test("AX-001 valid credentials reach the dashboard", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("[admin-email]");
    await page.getByLabel("Password").fill("[admin-password]");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  });

  test("AX-002 wrong password shows a specific error", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("[admin-email]");
    await page.getByLabel("Password").fill("not-the-password");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(/password/i, { timeout: 5_000 });
    await expect(alert).not.toContainText(/something went wrong|unexpected error/i);
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("viewer role", () => {
  test.use({ storageState: viewer.storageState });

  test("AX-004 read-only role never sees Delete, Isolate or Revoke", async ({ page }) => {
    for (const entry of STATIC_PAGES) {
      await page.goto(entry.path);
      await page.getByRole("navigation", { name: "Primary" }).waitFor();
      await expect(page.getByRole("button", { name: /\b(Delete|Isolate|Revoke)\b/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /\b(Delete|Isolate|Revoke)\b/ })).toHaveCount(0);
    }
  });
});

test.describe("admin role", () => {
  test("AX-007 alerts list loads within 3 seconds", async ({ page }) => {
    await page.goto(alertsUrl());
    await expect(page.getByRole("table", { name: "Alerts" })).toBeVisible({ timeout: 3_000 });
    await expect(page.getByRole("progressbar")).toHaveCount(0);
  });

  test("AX-008 alerts list shows an empty state", async ({ page }) => {
    await page.route("**/api/v1/alerts*", (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
    await page.goto(alertsUrl());
    await expect(page.getByRole("heading", { name: "No alerts yet" })).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
  });

  test("AX-009 alerts error state says what failed and the next step", async ({ page }) => {
    await page.route("**/api/v1/alerts*", (route) => route.fulfill({ status: 500, json: { error: "boom" } }));
    await page.goto(alertsUrl());
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(/couldn't load alerts/i);
    await expect(alert).toContainText(/try again|check your connection/i);
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  test("AX-010 changing a filter changes the table", async ({ page }) => {
    await page.goto(alertsUrl());
    await page.getByRole("table", { name: "Alerts" }).waitFor();
    const before = await page.locator("tbody tr").allInnerTexts();
    const request = page.waitForRequest((r) => r.url().includes("/api/v1/alerts") && r.url().includes("status=open"));
    await page.getByRole("combobox", { name: "Status" }).selectOption("open");
    await request;
    await expect.poll(() => page.locator("tbody tr").count()).toBeGreaterThan(0);
    const cells = page.getByRole("table", { name: "Alerts" }).getByRole("cell", { name: "Open" });
    expect(await cells.count()).toBeGreaterThan(0);
    const after = await page.locator("tbody tr").allInnerTexts();
    expect(after).not.toEqual(before);
  });

  test("AX-011 destructive action opens a confirmation naming the target", async ({ page }) => {
    await page.goto(alertsUrl());
    const row = page.getByRole("table", { name: "Alerts" }).locator("tbody tr").first();
    const target = (await row.getByRole("cell").first().innerText()).trim();
    await row.getByRole("button", { name: /^Isolate/ }).click();
    const dialog = page.getByRole("dialog", { name: "Isolate endpoint" });
    await expect(dialog).toContainText(target);
    await expect(dialog.getByRole("button", { name: /cancel/i })).toBeVisible();
    await dialog.getByRole("button", { name: /cancel/i }).click();
    await expect(dialog).toBeHidden();
  });

  test("AX-012 toast disappears within 6 seconds", async ({ page }) => {
    await page.goto(alertsUrl());
    const row = page.getByRole("table", { name: "Alerts" }).locator("tbody tr").first();
    await row.getByRole("button", { name: /^Isolate/ }).click();
    await page.getByRole("dialog", { name: "Isolate endpoint" }).getByRole("button", { name: "Isolate" }).click();
    const toast = page.getByRole("status");
    await expect(toast).toBeVisible();
    await expect(toast).toBeHidden({ timeout: 6_000 });
  });

  test("AX-013 table does not overflow the viewport at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(alertsUrl());
    await page.getByRole("table", { name: "Alerts" }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("AX-015 dashboard shows 4 KPI tiles with non-negative counts", async ({ page }) => {
    await page.goto(`/${variantQuery()}`);
    const tiles = page.getByTestId("kpi-tile");
    await expect(tiles).toHaveCount(4);
    for (const tile of await tiles.all()) await expect(tile.getByTestId("kpi-value")).toHaveText(/^\d[\d,]*$/);
  });

  test("AX-016 settings form validates before saving", async ({ page }) => {
    await page.goto(`/settings${variantQuery()}`);
    await page.getByLabel("Display name").fill("");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("alert")).toContainText(/display name is required/i);
    await page.getByLabel("Display name").fill("Dana Analyst");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("AX-017 session expiry redirects to login", async ({ page }) => {
    await page.goto(alertsUrl());
    await page.getByRole("table", { name: "Alerts" }).waitFor();
    await page.context().clearCookies();
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Users" }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 5_000 });
    await expect(page.getByRole("table")).toHaveCount(0);
  });

  test("AX-018 every page sets a title naming the page", async ({ page }) => {
    for (const entry of STATIC_PAGES) {
      await page.goto(entry.path);
      await expect(page).toHaveTitle(heading(entry.id === "dashboard" ? "Dashboard" : entry.id));
    }
  });

  test("AX-019 the 404 page has a way back", async ({ page }) => {
    await page.goto(`/this-page-does-not-exist${variantQuery()}`);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("main")).toMatchAriaSnapshot();
    await page.getByRole("link", { name: "Back to dashboard" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  });

  test("AX-021 no page scrolls horizontally at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const entry of STATIC_PAGES) {
      await page.goto(entry.path);
      await settle(page);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, `${entry.id} overflows: scrollWidth ${width}`).toBeLessThanOrEqual(390);
    }
  });

  test("AX-022 keyboard order on alerts reaches filter, table, row actions", async ({ page }) => {
    await page.goto(alertsUrl());
    await page.getByRole("table", { name: "Alerts" }).waitFor();
    const seen: string[] = [];
    for (let i = 0; i < 12 && seen.length < 3; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => !!document.activeElement?.closest('[data-testid="kpi-tile"], header'))) continue;
      seen.push(
        await page.evaluate(() => {
          const el = document.activeElement!;
          if (el.closest('[role="table"], table')) return "table";
          if (el.getAttribute("aria-label") === "Status") return "filter";
          if (el.closest("tbody tr")) return "row-actions";
          return "other";
        }),
      );
    }
    expect(seen.filter((s) => s !== "other")).toEqual(["filter", "table", "row-actions"]);
  });

  test("AX-023 variant B of new-nav shows the same alerts as the control", async ({ page }) => {
    const rows = async (query: string) => {
      await page.goto(`/alerts${query}`);
      await page.getByRole("table", { name: "Alerts" }).waitFor();
      return (await page.locator("tbody tr").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
    };
    const control = await rows(variantQuery());
    const variantB = await rows(variantQuery("new-nav", "B"));
    expect(variantB.length).toBeGreaterThan(0);
    expect(variantB).toEqual(control);
  });

  test("AX-024 variant C of alert-layout keeps body text contrast >= 4.5:1 in the dark theme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (document.body.dataset.theme = "dark")));
    await page.goto(`/alerts${variantQuery("alert-layout", "C")}`);
    await page.getByRole("table", { name: "Alerts" }).waitFor();
    const failures = await page.evaluate(() => {
      // WCAG 2.x relative luminance from the browser's computed styles.
      const luminance = (rgb: string) => {
        const [r, g, b] = rgb.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
        const channel = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const opaqueBackground = (el: HTMLElement) => {
        let node: HTMLElement | null = el;
        while (node) {
          const color = getComputedStyle(node).backgroundColor;
          if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
          node = node.parentElement;
        }
        return "rgb(255, 255, 255)";
      };
      return [...document.body.querySelectorAll<HTMLElement>("*")]
        .filter((el) => (el.textContent ?? "").trim() && el.getBoundingClientRect().width > 0)
        .filter((el) => ![...el.children].some((child) => (child.textContent ?? "").trim()))
        .map((el) => {
          const ink = luminance(getComputedStyle(el).color);
          const back = luminance(opaqueBackground(el));
          return { text: (el.textContent ?? "").trim().slice(0, 40), ratio: (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05) };
        })
        .filter((f) => f.ratio < 4.5)
        .map((f) => `${f.text} (${f.ratio.toFixed(2)}:1)`);
    });
    expect(failures, "text below 4.5:1 in the dark theme").toEqual([]);
  });

  test("AX-027 after logout no user PII remains in the DOM", async ({ page }) => {
    await page.goto(alertsUrl());
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    const html = await page.evaluate(() => document.documentElement.outerHTML);
    expect(html).not.toContain("[admin-email]");
    expect(html).not.toContain("Dana Analyst");
    expect(html.toLowerCase()).not.toContain(TENANT_ID);
  });
});

/** Waits for network quiet so late layout shifts are measured, not skipped. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  for (const entry of PAGES) if (entry.dismiss.length) await dismiss(page, entry);
}
