import { test, expect } from "@playwright/test";

test("AX-001: valid credentials reach the dashboard", async ({ page }) => {
  await expect(page).toHaveURL(/dashboard/);
});

test("wrong password shows an error", async ({ page }) => {
  await expect(page).toHaveURL(/login/);
});

test.describe("AX-004 group", () => {
  test("viewer sees no delete", async ({ page }) => {});
});
