// goldberry template: adapt every [...] bracket; delete this comment when done
//
// Tenant isolation and secret hygiene, checked against the rendered DOM rather than
// the API: what the browser received is what a user could see.
import { test, expect } from "@playwright/test";
import { role, STATIC_PAGES, SECRET_PATTERNS, KNOWN_SECRETS, TENANT_ID, variantQuery } from "./helpers";

const ALL_ROLES = ["admin", "viewer"].map(role);

function secretHit(html: string): string | null {
  for (const secret of KNOWN_SECRETS) if (html.includes(secret)) return secret;
  for (const pattern of SECRET_PATTERNS) {
    const m = pattern.exec(html);
    if (m) return m[0];
  }
  return null;
}

for (const r of ALL_ROLES) {
  test.describe(`role ${r.id}`, () => {
    test.use({ storageState: r.storageState });

    for (const entry of STATIC_PAGES) {
      test(`AX-005 ${entry.id} renders only tenant ${TENANT_ID}`, async ({ page }) => {
        await page.goto(`${entry.path}${variantQuery()}`);
        await page.waitForLoadState("networkidle");
        const foreign = await page.evaluate(
          (current) =>
            [...document.querySelectorAll("[data-tenant-id]")]
              .map((el) => el.getAttribute("data-tenant-id"))
              .filter((id) => id !== current),
          TENANT_ID,
        );
        expect(foreign, `foreign tenant ids on ${entry.path}`).toEqual([]);
        const html = await page.evaluate(() => document.documentElement.outerHTML);
        const hit = secretHit(html);
        expect(hit, `secret material rendered on ${entry.path}`).toBeNull();
      });

      test(`AX-006 ${entry.id} renders no credential in the DOM`, async ({ page }) => {
        await page.goto(`${entry.path}${variantQuery()}`);
        await page.waitForLoadState("networkidle");
        const html = await page.evaluate(() => document.documentElement.outerHTML);
        for (const secret of KNOWN_SECRETS) expect(html.includes(secret), `known secret rendered on ${entry.path}`).toBe(false);
        for (const pattern of SECRET_PATTERNS) expect(pattern.test(html), `${pattern} matched on ${entry.path}`).toBe(false);
      });
    }
  });
}
