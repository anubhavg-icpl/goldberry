import { test } from "@playwright/test";

test.skip("later", () => {});
test.only("focus", () => {});
test("clock", async () => {
  await new Promise((r) => setTimeout(r, 500));
  await page.waitForTimeout(300);
});
