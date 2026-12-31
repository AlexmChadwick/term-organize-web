/** SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { emptyPlanFilters, emptyUserData } from "../src/lib/user";
import manifest from "../package.json";

async function expectSingleDisclaimer(page: Page) {
  await expect(page.getByRole("contentinfo")).toContainText("Term Organize is unofficial. Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.");
  // Count occurrences, including two copies rendered inside a single element.
  expect((await page.locator("body").innerText()).match(/\bunofficial\b/gi)).toHaveLength(1);
  await expect(page.locator('meta[content*="Term Organize is unofficial" i]')).toHaveCount(0);
}

test("privacy, license and web source are accessible from the footer", async ({ page }) => {
  await page.goto("/");
  const summary = page.getByRole("listitem").filter({ hasText: "How privacy works" });
  await expect(summary).toContainText("course codes from your plans for public catalog lookups");
  await expect(summary).toContainText("If you enable closed-browser alerts, it also stores your push subscription and watched sections");
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByRole("link", { name: "Source code" })).toHaveAttribute("href", "https://github.com/AlexmChadwick/term-organize-web");
  await footer.getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  const main = page.getByRole("main");
  await expect(main).toContainText("Course codes from your plans are sent to this server for public catalog lookups");
  await expect(main).toContainText("by course code, with no user identifier");
  await expect(main).not.toContainText(/no student (personal )?data leaves the browser/i);
  await expect(main).toContainText("compares course titles and applies your declared equivalences locally");
  await expect(main).toContainText("declared equivalents, possible course renumberings and outstanding requirements");
  await expect(main).toContainText("push subscription");
  await expect(main).toContainText("first 40 watched sections across all terms");
  await expect(main).toContainText("last seat and waitlist counts");
  await footer.getByRole("link", { name: "About and license" }).click();
  await expect(main).toContainText(`Web version ${manifest.version}`);
  await main.getByRole("link", { name: "GNU Affero General Public License v3.0" }).click();
  await expect(main.locator("pre")).toContainText("GNU AFFERO GENERAL PUBLIC LICENSE");
  await expectSingleDisclaimer(page);
});

for (const path of ["/", "/privacy", "/legal", "/settings"]) {
  test(`accessibility smoke on ${path}`, async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(path);
    if (path === "/" || path === "/settings") {
      await expect(page.getByRole("contentinfo")).toContainText("courses in this snapshot");
    }
    await expectSingleDisclaimer(page);
    if (path === "/") await expect(page.getByText(/It cannot enroll you/)).toBeVisible();
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") {
        await page.getByRole("button", { name: "Switch to dark mode" }).click();
        await expect(page.locator("html")).toHaveClass(/dark/);
      }
      const overflow = await page.locator("html, .app-shell, .topbar, main, footer").evaluateAll((elements) =>
        elements.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.tagName)
      );
      expect(overflow, theme).toEqual([]);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]), theme).toEqual([]);
    }
  });
}

test("direct privacy visits leave saved plans alone and defer course requests", async ({ page }) => {
  const key = "term-organize.user.v1";
  const data = emptyUserData();
  data.preferences.selectedTermCode = "202730";
  data.plans.push({
    id: "saved", name: "Saved test schedule", isPrimary: true, termCode: "202730", createdAt: 1, updatedAt: 2,
    courses: [{ key: { subject: "CS", number: "3000" }, colorIndex: 0, excludedCRNs: [], isRequired: true }],
    filters: emptyPlanFilters(), selectedCRNs: [], favoriteCombinations: [],
  });
  const fixture = JSON.stringify(data, null, 2);
  await page.addInitScript(({ key, fixture }) => {
    // Seed only once. A full page navigation must not mask deletion or reset the log.
    const log = "fixture-access";
    if (sessionStorage.getItem(log) === null) {
      localStorage.setItem(key, fixture);
      sessionStorage.setItem(log, "");
    }
    for (const method of ["getItem", "setItem", "removeItem", "clear"] as const) {
      const original = Storage.prototype[method];
      Object.defineProperty(Storage.prototype, method, {
        value(this: Storage, ...args: string[]) {
          if (this === localStorage && (args[0] === key || method === "clear")) {
            sessionStorage.setItem(log, sessionStorage.getItem(log) + method + " ");
          }
          return Reflect.apply(original, this, args);
        },
      });
    }
  }, { key, fixture });
  const checkUntouched = async () => {
    // Read the named property directly to avoid recording our own assertion.
    expect(await page.evaluate((key) => localStorage[key], key)).toBe(fixture);
    expect(await page.evaluate(() => sessionStorage.getItem("fixture-access"))).toBe("");
  };
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) requests.push(pathname);
  });
  await page.route("**/api/catalog/202730", async (route) => {
    const snapshot = gunzipSync(await readFile("data/term-202730.json.gz"));
    await route.fulfill({ contentType: "application/json", body: snapshot });
  });
  const details = "/api/catalog/202730/details";
  await page.route(`**${details}`, (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/privacy");
  await checkUntouched();
  await page.getByRole("contentinfo").getByRole("link", { name: "About and license" }).click();
  await expect(page).toHaveURL(/\/legal$/);
  await checkUntouched();
  await page.getByRole("main").getByRole("link", { name: "GNU Affero General Public License v3.0" }).click();
  await expect(page.getByRole("main").locator("pre")).toBeVisible();
  expect(requests).toEqual([]);
  await checkUntouched();

  await page.getByRole("link", { name: "Term Organize home" }).click();
  await expect(page.getByRole("heading", { name: "Busy subjects" })).toBeVisible();
  await expect(page.getByText("Saved test schedule", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("fixture-access"))).toMatch(/^getItem /);
  expect(requests).toContain("/api/catalog/202730");
  expect(requests).not.toContain(details);
  const loading = page.waitForRequest(`**${details}`);
  await page.getByRole("navigation").getByRole("link", { name: "Search" }).click();
  expect((await loading).method()).toBe("POST");
});
