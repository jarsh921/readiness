import { test, expect } from "@playwright/test";

// Fixture-only — never executed by this project's own test suite. The
// import alone is what the test-coverage check's e2e-tooling detection
// looks for; this file doesn't need to be runnable.
test("loads home page", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/./);
});
