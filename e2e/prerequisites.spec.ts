import { expect, test } from "./fixtures";
import { sectionsFromBanner } from "../src/lib/banner";

for (const order of ["live before catalog", "live during background details"] as const) {
  test(`course, plan and reverse links agree with ${order}`, async ({ page }) => {
    const liveFirst = order === "live before catalog";
    const oldRule = { s: "CS", n: "1800" };
    const newRule = liveFirst ? null : { s: "CS", n: "2100" };
    const courses = ["3000", "1800", "2100"].map((number) => ({
      subject: "CS", number, title: `Example ${number}`, description: "Initial snapshot",
      minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], detailsLoaded: true,
      prereqs: number === "3000" ? oldRule : null,
    }));
    const [section] = sectionsFromBanner([{ courseReferenceNumber: "30001", subject: "CS", courseNumber: "3000" }]);
    const snapshot = {
      version: 1, term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      generatedAt: 1, sectionsUpdatedAt: 1, courses, subjects: [], attributes: [], campuses: [],
      sections: [{ ...section, prereqs: oldRule, restrictions: liveFirst ? [] : null }],
    };
    await page.addInitScript((courses) => {
      const rows = courses.map(({ subject, number, title }) => ({
        id: number, key: { subject, number }, title, label: `CS ${number}`, credits: 4,
      }));
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        version: 1, preferences: { selectedTermCode: "202730" },
        degreePlans: [{
          id: "plan", name: "Example", isPrimary: true, completed: [], substitutions: [], courseEquivalences: [],
          createdAt: 1, updatedAt: 1, terms: [{ id: "fall", season: "fall", year: 2027, courses: rows }],
        }],
      }));
    }, courses);
    const live = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<void>();
    const details = Promise.withResolvers<void>();
    await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
    await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: { courses: [] } }));
    await page.route("**/api/banner/offerings", (route) => route.fulfill({ json: { checkedTerms: [], offered: [] } }));
    await page.route("**/api/catalog/202730", async (route) => {
      await catalog.promise;
      await route.fulfill({ json: snapshot });
    });
    await page.route("**/api/catalog/202730/details", async (route) => {
      await details.promise;
      const filled = courses.map((course) => ({ ...course, description: "Background details" }));
      await route.fulfill({ json: { remaining: 0, catalog: { ...snapshot, courses: filled } } });
    });
    await page.route("**/api/banner/course?**", async (route) => {
      await live.promise;
      const target = new URL(route.request().url()).searchParams.get("number") === "3000";
      await route.fulfill({ json: target ? {
        fetchedAt: 2,
        coursePatch: { prereqs: newRule, detailsLoaded: true },
        sections: [{ ...section, prereqs: newRule, prereqsLoaded: true }],
      } : { fetchedAt: 2, coursePatch: {}, sections: [] } });
    });

    const pendingDetails = liveFirst ? null : page.waitForRequest("**/api/catalog/202730/details");
    await page.goto("/course/202730/CS/3000");
    if (!liveFirst) {
      catalog.resolve();
      await pendingDetails;
      await expect(page.getByRole("link", { name: "CS 1800" })).toBeVisible();
    }
    live.resolve();
    await expect(page.getByText("Seats refreshed from Banner.")).toBeVisible();
    if (liveFirst) catalog.resolve();
    else details.resolve();
    // Wait for the stale snapshot to be installed before inspecting its rules.
    await expect(page.getByText(liveFirst ? "Initial snapshot" : "Background details")).toBeVisible();
    const prerequisites = page.locator("section").filter({ has: page.getByRole("heading", { name: "Prerequisites", exact: true }) });
    await expect(prerequisites).toContainText(newRule ? "CS 2100" : "None listed.");
    await expect(prerequisites).not.toContainText("CS 1800");

    // The hidden Watch label must scroll with the table, without widening the page.
    await expect(page.getByRole("columnheader", { name: "Watch" })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.getByRole("link", { name: "Degree", exact: true }).click();
    await expect(page.getByRole("link", { name: "CS 3000", exact: true })).toBeVisible();
    await expect(page.getByText(/CS 3000 is missing/)).toHaveText(newRule ? ["CS 3000 is missing CS 2100"] : []);
    await page.getByRole("link", { name: "CS 1800", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Example 1800" })).toBeVisible();
    await expect(page.getByText("No later course in this snapshot lists it.")).toBeVisible();
    await expect(page.getByRole("link", { name: /^CS 3000/ })).toHaveCount(0);
    if (newRule) {
      await page.getByRole("link", { name: "Degree", exact: true }).click();
      await page.getByRole("link", { name: "CS 2100", exact: true }).click();
      await expect(page.getByRole("link", { name: "CS 3000 Example 3000" })).toHaveAttribute("href", "/course/202730/CS/3000");
    }
  });
}

test("a newer snapshot replaces cached live seats and prerequisite links", async ({ page }) => {
  const [section] = sectionsFromBanner([{
    courseReferenceNumber: "30001", subject: "CS", courseNumber: "3000", maximumEnrollment: 30, seatsAvailable: 0,
  }]);
  const catalog = Promise.withResolvers<void>();
  await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
  await page.route("**/api/catalog/202730", async (route) => {
    await catalog.promise;
    await route.fulfill({ json: {
      version: 1, term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      generatedAt: 1, sectionsUpdatedAt: 3, subjects: [], attributes: [], campuses: [],
      courses: [{
        subject: "CS", number: "3000", title: "Updated snapshot", description: "",
        minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], detailsLoaded: true, prereqs: { s: "CS", n: "2100" },
      }],
      sections: [{ ...section, restrictions: [] }],
    } });
  });
  await page.route("**/api/banner/course?**", (route) => route.fulfill({ json: {
    fetchedAt: 2, coursePatch: { prereqs: { s: "CS", n: "1800" } }, sections: [{ ...section, seatsRemaining: 5 }],
  } }));
  await page.goto("/course/202730/CS/3000");
  const grid = page.getByRole("grid", { name: "Sections" });
  await expect(grid).toContainText("5 of 30 seats");
  await expect(page.getByRole("link", { name: "CS 1800" })).toBeVisible();
  catalog.resolve();
  await expect(page.getByRole("heading", { name: "Updated snapshot" })).toBeVisible();
  await expect(grid).toContainText("0 of 30 seats");
  await expect(page.getByRole("link", { name: "CS 2100" })).toBeVisible();
  await expect(page.getByText("Seats refreshed from Banner.")).toHaveCount(0);
});

test("local dependents stay navigable when an absent course lookup fails and a retry finds nothing", async ({ page }) => {
  await page.route("**/api/banner/course?**", (route) => route.fulfill({ json: { fetchedAt: 2, sections: [], coursePatch: {} } }));
  let attempts = 0;
  await page.route("**/api/banner/course-info", (route) => {
    if (++attempts === 1) return route.fulfill({ status: 502, json: { error: "Unavailable" } });
    return route.fulfill({ json: { courses: [{ id: "CS 2510", kind: "notFound" }] } });
  });

  await page.goto("/course/202710/CS/2510");
  const retry = page.getByRole("button", { name: "Try again" });
  const dependent = page.getByRole("link", { name: "CS 3000", exact: true });
  await expect(retry).toBeVisible();
  await expect(dependent).toHaveAttribute("href", "/course/202710/CS/3000");

  await retry.click();
  await expect(page.getByRole("link", { name: "Search for CS 2510" })).toBeVisible();
  await expect(dependent).toHaveAttribute("href", "/course/202710/CS/3000");
  await dependent.click();
  await expect(page).toHaveURL(/\/course\/202710\/CS\/3000$/);
  await expect(page.getByRole("heading", { name: "Algorithms and Data" })).toBeVisible();
});

test("a successful live refresh clears a pending corequisite read", async ({ page }) => {
  const [section] = sectionsFromBanner([{ courseReferenceNumber: "30001", subject: "CS", courseNumber: "3000" }]);
  await page.route("**/api/catalog/202730", async (route) => {
    await route.fulfill({ json: {
      version: 1, term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      generatedAt: 1, sectionsUpdatedAt: 1, subjects: [], attributes: [], campuses: [],
      courses: [{
        subject: "CS", number: "3000", title: "Algorithms and Data", description: "Confirmed empty prerequisites.",
        minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], detailsLoaded: true,
        prereqs: null, coreqs: null, pendingRequisites: { prereqCRNs: [], coreqs: true },
      }],
      sections: [{ ...section, restrictions: [] }],
    } });
  });
  const live = Promise.withResolvers<void>();
  await page.route("**/api/banner/course?**", async (route) => {
    await live.promise;
    await route.fulfill({ json: {
      fetchedAt: 2,
      coursePatch: { coreqs: null, detailsLoaded: true, pendingRequisites: null },
      sections: [{ ...section, restrictions: [] }],
    } });
  });
  await page.goto("/course/202730/CS/3000");
  const corequisites = page.locator("section").filter({ has: page.getByRole("heading", { name: "Corequisites", exact: true }) });
  await expect(corequisites).toContainText("Corequisites unavailable.");
  live.resolve();
  await expect(corequisites).toContainText("None listed.");
  await expect(corequisites).not.toContainText("Corequisites unavailable.");
});

test("a failed corequisite read keeps a confirmed empty prerequisite visible", async ({ page }) => {
  const [section] = sectionsFromBanner([{ courseReferenceNumber: "30001", subject: "CS", courseNumber: "3000" }]);
  await page.route("**/api/catalog/202730", async (route) => {
    await route.fulfill({ json: {
      version: 1, term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      generatedAt: 1, sectionsUpdatedAt: 1, subjects: [], attributes: [], campuses: [],
      courses: [{
        subject: "CS", number: "3000", title: "Algorithms and Data", description: "Confirmed empty prerequisites.",
        minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], detailsLoaded: true,
        prereqs: null, coreqs: null, pendingRequisites: { prereqCRNs: [], coreqs: true },
      }],
      sections: [{ ...section, restrictions: [] }],
    } });
  });
  await page.goto("/course/202730/CS/3000");
  const prerequisites = page.locator("section").filter({ has: page.getByRole("heading", { name: "Prerequisites", exact: true }) });
  const corequisites = page.locator("section").filter({ has: page.getByRole("heading", { name: "Corequisites", exact: true }) });
  await expect(prerequisites).toContainText("None listed.");
  await expect(prerequisites).not.toContainText("Prerequisites unavailable.");
  await expect(corequisites).toContainText("Corequisites unavailable.");
  await expect(corequisites).not.toContainText("None listed.");
});
