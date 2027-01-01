import { test as base, expect, type Page } from "@playwright/test";

/** Keep browser tests off live Banner unless a spec overrides these routes. */
async function stubBannerAndDetails(page: Page) {
  await page.route("**/api/banner/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/terms")) return route.fulfill({ json: { terms: [], bundled: [] } });
    if (path.endsWith("/course-info")) return route.fulfill({ json: { courses: [] } });
    if (path.endsWith("/offerings")) return route.fulfill({ json: { checkedTerms: [], offered: [] } });
    if (path.endsWith("/watch")) return route.fulfill({ json: { sections: [] } });
    return route.fulfill({ status: 502, json: { error: "Banner is stubbed in browser tests." } });
  });
  await page.route("**/api/catalog/*/details", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    // Leave the installed catalog in place. Specs that need a fill override this route.
    return route.fulfill({ status: 502, json: { error: "Details fill is stubbed in browser tests." } });
  });
}

export const test = base.extend({
  page: async ({ page }, provide) => {
    await stubBannerAndDetails(page);
    await provide(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  },
});

export { expect };
export type { Page };
