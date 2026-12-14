// goldberry template: adapt every [...] bracket; delete this comment when done
//
// Visual regression for frozen pages (manifest `frozen: true`): light theme, three
// viewports. Baselines live next to this file and are replaced only by a gold-only MR.
import { test, expect } from "@playwright/test";
import { role, PAGES, dismiss, variantQuery } from "./helpers";

// Keep in sync with settings.capture.viewports in gold/manifest.json.
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 1024, height: 768 },
  { name: "mobile", width: 390, height: 844 },
];

const FROZEN = PAGES.filter((p) => p.frozen && !p.path.includes("{"));

test.use({ storageState: role("admin").storageState, colorScheme: "light" });

for (const viewport of VIEWPORTS) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const entry of FROZEN) {
      test(`AX-015 ${entry.id} matches the approved baseline (${viewport.name}, light)`, async ({ page }) => {
        await page.goto(`${entry.path}${variantQuery()}`);
        await page.waitForLoadState("networkidle");
        await dismiss(page, entry);
        await expect(page).toHaveScreenshot(`${entry.id}-${viewport.name}-light.png`, {
          animations: "disabled",
          maxDiffPixelRatio: 0.1,
        });
      });
    }
  });
}
