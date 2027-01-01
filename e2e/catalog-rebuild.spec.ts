import { expect, test } from "./fixtures";
import { sectionsFromBanner } from "../src/lib/banner";

for (const [failure, pending] of [
  ["rejected", "initial load"],
  ["rejected", "detail fill"],
  ["truncated", "initial load"],
] as const) {
  test(`a ${failure} rebuild leaves the ${pending} running`, async ({ page }) => {
    const course = {
      subject: "CS", number: "3000", title: "Initial title", description: "",
      minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], detailsLoaded: false,
    };
    const [section] = sectionsFromBanner([{ courseReferenceNumber: "30001", subject: "CS", courseNumber: "3000" }]);
    const snapshot = {
      version: 1, term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      generatedAt: 1, sectionsUpdatedAt: 1, courses: [course], sections: [section],
      subjects: [], attributes: [], campuses: [],
    };
    const catalog = "**/api/catalog/202730";
    const release = Promise.withResolvers<void>();
    await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
    await page.route(catalog, async (route) => {
      if (route.request().method() === "POST") {
        if (failure === "truncated") return route.fulfill({ status: 200, contentType: "application/json", body: '{"term":' });
        return route.fulfill({ status: 502, json: { error: "Rebuild failed" } });
      }
      if (pending === "initial load") await release.promise;
      await route.fulfill({ json: snapshot });
    });
    await page.route(`${catalog}/details`, async (route) => {
      await release.promise;
      const filled = {
        ...snapshot, courses: [{ ...course, title: "Updated course title", detailsLoaded: true }],
        sections: [{ ...section, restrictions: [] }],
      };
      await route.fulfill({ json: { remaining: 0, catalog: filled } });
    });

    const started = page.waitForRequest(pending === "initial load" ? catalog : `${catalog}/details`);
    await page.goto("/settings");
    await started;
    const failed = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/catalog/202730"));
    const rebuild = page.getByRole("button", { name: "Rebuild this term from Banner" });
    await rebuild.click();
    expect((await failed).status()).toBe(failure === "truncated" ? 200 : 502);
    await expect(rebuild).toBeEnabled();
    const message = failure === "truncated" ? "Couldn't download that term." : "Rebuild failed";
    await expect.soft(page.getByRole("alert").filter({ hasText: message })).toBeVisible({ timeout: 5000 });
    release.resolve();

    await expect(page.getByText(/courses in this snapshot/)).toBeVisible();
    await page.getByRole("link", { name: "Search", exact: true }).press("Enter");
    await page.getByRole("textbox", { name: "Search" }).fill("CS 3000");
    await expect(page.getByRole("grid", { name: "Search results" })).toContainText("Updated course title");
    await expect(page.getByRole("alert").filter({ hasText: message })).toHaveCount(0, { timeout: 5000 });
  });
}

for (const outcome of ["continues", "stops"] as const) {
  test(`a detail fill with a flat remaining count ${outcome}`, async ({ page }) => {
    const course = {
      subject: "CS", number: "3000", title: "Algorithms and Data", description: "",
      minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], detailsLoaded: false,
    };
    const snapshot = {
      version: 1, term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      generatedAt: 1, sectionsUpdatedAt: 1, courses: [course], sections: [], subjects: [], attributes: [], campuses: [],
    };
    let batches = 0;
    await page.route("**/api/catalog/202730", (route) => route.fulfill({ json: snapshot }));
    await page.route("**/api/catalog/202730/details", async (route) => {
      batches += 1;
      const finished = outcome === "continues" && batches === 4;
      await route.fulfill({ json: {
        remaining: finished ? 0 : 30, untried: 5, progressed: outcome === "continues" ? 1 : 0,
        catalog: finished ? { ...snapshot, courses: [{ ...course, detailsLoaded: true }] } : snapshot,
      } });
    });
    await page.goto("/search");
    const notice = page.getByText("Some course details could not be read from Banner.");
    if (outcome === "continues") {
      await expect.poll(() => batches).toBe(4);
      await expect(page.getByText(/Loading this term's course descriptions/)).toHaveCount(0);
      await expect(notice).toHaveCount(0);
    } else {
      await expect(notice).toBeVisible();
      expect(batches).toBe(2);
    }
  });
}
