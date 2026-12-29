import { expect, test, type Page, type Route } from "@playwright/test";
import { mergeCatalog } from "../src/lib/banner";

const term = { code: "202730", bannerDescription: "Spring 2027 Semester" };
const empty = mergeCatalog({ term, fresh: [] });
const catalog = mergeCatalog({
  term,
  fresh: [{
    subject: "CS", courseNumber: "1000", courseReferenceNumber: "12345",
    courseTitle: "Example course", sequenceNumber: "01", maximumEnrollment: 20, seatsAvailable: 4,
    meetingsFaculty: [{
      faculty: [{ displayName: "Example, Test" }],
      meetingTime: { building: "EX", room: "100", monday: true, beginTime: "0900", endTime: "1000" },
    }],
  }],
});
const terms = [{ code: term.code, name: "Spring 2027" }];

async function mockServices(page: Page) {
  await page.route("**/api/**", (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/banner/terms": return route.fulfill({ json: { terms } });
      case "/api/catalog/202730": return route.fulfill({ json: catalog });
      case "/api/catalog/202730/details": return route.fulfill({ json: { catalog, remaining: 0 } });
      case "/api/banner/course": return route.fulfill({ json: { sections: catalog.sections, coursePatch: catalog.courses[0] } });
      case "/api/push/vapid": return route.fulfill({ json: { configured: false } });
      default: return route.fulfill({ status: 503 });
    }
  });
}

const pages = [
  ["/", "Build the term before Banner does it for you."],
  ["/search?q=CS", "Course search"],
  ["/schedule", "Schedule"],
  ["/rooms", "Free rooms"],
  ["/professors", "Professors"],
  ["/professor/Example%2C%20Test", "Test Example"],
  ["/course/202730/CS/1000", "Example course"],
  ["/section/202730/12345", /CS 1000/],
  ["/degree", "Degree plan"],
  ["/watchlist", "Seat alerts"],
  ["/settings", "Settings"],
  ["/legal", "About Term Organize"],
  ["/license", "GNU Affero General Public License"],
  ["/no-such-page", "That page is not in the catalog."],
] as const;

test.describe("page recovery", () => {
  // Keep worker interception out of request mocks. Test real worker navigation separately.
  test.use({ serviceWorkers: "block" });

  for (const [path, heading] of pages) {
    test(`slow, empty, Banner outage and offline recovery on ${path}`, async ({ page, context }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.clock.install();
      await mockServices(page);
      let state = "slow";
      const stalled: Route[] = [];
      await page.route("**/api/catalog/202730", (route) => {
        if (state === "slow") {
          stalled.push(route);
          return;
        }
        if (state === "empty") return route.fulfill({ json: empty });
        if (state === "outage") return route.fulfill({ status: route.request().method() === "GET" ? 404 : 503 });
        return route.fallback();
      });

      await page.goto(path);
      const main = page.getByRole("main");
      const retry = main.getByRole("button", { name: "Retry catalog" });
      await expect.poll(() => stalled.length).toBeGreaterThan(0);
      await page.clock.fastForward(4500);
      await expect(main.getByRole("status").filter({ hasText: "taking longer" })).toBeVisible();
      state = "empty";
      await retry.press("Enter");
      await expect(main.getByRole("alert")).toContainText("catalog is empty");
      state = "outage";
      await retry.click();
      await expect(main.getByRole("alert")).toContainText("Banner");
      state = "ready";
      await retry.click();
      await expect(main.getByRole("alert")).toHaveCount(0);
      await expect(page.getByText(/courses in this snapshot/)).toBeVisible();
      await expect(main.getByRole("heading", { name: heading, exact: true })).toBeVisible();

      // Late responses from a cancelled load must not replace the successful retry.
      for (const route of stalled) await route.fulfill({ json: empty });
      await context.setOffline(true);
      await expect(main.getByRole("alert")).toContainText("offline");
      await expect(main.getByRole("button", { name: "Retry connection" })).toBeVisible();
      await expect(main.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await context.setOffline(false);
      await expect(main.getByRole("alert")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
});

test("an offline document navigation has a standalone retry at the original URL", async ({ page, context }) => {
  await mockServices(page);
  await page.goto("/");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.goto("/search?q=CS");
  await expect(page.getByRole("alert")).toContainText("offline");
  await expect(page.getByText(/Unofficial.*Northeastern University or Sandbox/)).toBeVisible();
  await context.setOffline(false);
  await page.getByRole("button", { name: "Retry page" }).click();
  await expect(page).toHaveURL(/\/search\?q=CS$/);
  await expect(page.getByRole("grid", { name: "Search results" })).toBeVisible();
});
