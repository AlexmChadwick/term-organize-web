import { expect, test, type Page } from "@playwright/test";
import type { TermCatalog } from "../src/lib/models";

const CPS_NOTE = "Restricted to CPS (College of Professional Studies) students";

test("undergrad and grad filter combines with the other filters", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop screenshots only");
  await page.addInitScript(() => localStorage.setItem("term-organize.theme", "light"));
  await page.goto("/search?q=cs");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: /^Filters/ }).click();
  const panel = page.getByRole("radiogroup", { name: "Undergrad or grad" });
  await page.getByRole("radio", { name: "Undergrad", exact: true }).click();
  await expect.poll(async () => below5000(page)).toBe(true);
  await page.getByRole("checkbox", { name: "No prerequisites" }).check();
  await page.getByRole("checkbox", { name: "No corequisites" }).check();
  await expect.poll(async () => below5000(page)).toBe(true);

  await page.getByRole("radio", { name: "Grad", exact: true }).click();
  await expect.poll(async () => atLeast5000(page)).toBe(true);

  const light = testInfo.outputPath("level-filter-light.png");
  await panel.screenshot({ path: light });
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("radio", { name: "Grad", exact: true })).toBeChecked();
  const dark = testInfo.outputPath("level-filter-dark.png");
  await panel.screenshot({ path: dark });

  await page.reload();
  await page.getByRole("button", { name: /^Filters/ }).click();
  await expect(page.getByRole("radio", { name: "Grad", exact: true })).toBeChecked();
});

test("a CPS-only course shows the restriction note", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop screenshots only");
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.theme", "light");
    // A fresh session opens the newest bundled term (Spring 2027). This fixture is Fall 2026.
    localStorage.setItem("term-organize.user.v1", JSON.stringify({ version: 1, preferences: { selectedTermCode: "202710" } }));
  });
  await page.route("**/api/catalog/202710", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({ json: cpsCatalog() });
  });
  await page.goto("/search?q=ITC%201000");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  const option = page.getByRole("row", { name: /ITC 1000/ });
  await expect(option).toBeVisible();
  await expect(option).toContainText(CPS_NOTE);
  await option.click();
  const details = page.getByRole("complementary", { name: "Course details" });
  await expect(details).toContainText(CPS_NOTE);
  await expect(details.getByRole("heading", { name: "Computers and Society" })).toBeVisible();

  const light = testInfo.outputPath("cps-only-light.png");
  await option.screenshot({ path: light });
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(option).toContainText(CPS_NOTE);
  const dark = testInfo.outputPath("cps-only-dark.png");
  await option.screenshot({ path: dark });
});

async function below5000(page: Page): Promise<boolean> {
  const numbers = await courseNumbers(page);
  return numbers.length > 0 && numbers.every((number) => number < 5000);
}

async function atLeast5000(page: Page): Promise<boolean> {
  const numbers = await courseNumbers(page);
  return numbers.length > 0 && numbers.every((number) => number >= 5000);
}

async function courseNumbers(page: Page): Promise<number[]> {
  const names = await page.getByRole("grid", { name: "Search results" }).getByRole("row").allTextContents();
  return names.flatMap((name) => {
    const match = name.match(/CS (\d+)/);
    return match ? [Number(match[1])] : [];
  });
}

function cpsCatalog(): TermCatalog {
  const course = {
    subject: "ITC",
    number: "1000",
    title: "Computers and Society",
    description: "A fixture course restricted to College of Professional Studies students.",
    minCredits: 4,
    maxCredits: 4,
    attributes: [],
    prereqs: null,
    coreqs: null,
    postreqs: [],
    specialTopics: false,
    detailsLoaded: true,
  };
  const restrictions = [{ kind: "must" as const, category: "Levels", values: ["CPS - Undergraduate Semester (UC)"] }];
  const section = {
    crn: "34087",
    subject: "ITC",
    number: "1000",
    title: "Computers and Society",
    sectionNumber: "01",
    partOfTerm: "1",
    seatCapacity: 20,
    seatsRemaining: 5,
    enrollment: 15,
    waitlistCapacity: 0,
    waitlistCount: 0,
    waitlistRemaining: 0,
    classType: "Lecture",
    honors: false,
    campus: "Boston",
    meetings: [],
    crossListCRNs: [],
    attributes: [],
    restrictions,
  };
  return {
    version: 1,
    term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 1,
    sectionsUpdatedAt: 1,
    courses: [course],
    sections: [section],
    subjects: [{ code: "ITC", name: "Information Technology" }],
    attributes: [],
    campuses: [],
  };
}

async function mockTermSwitch(page: Page, fall: TermCatalog) {
  const spring = cpsCatalog();
  spring.term = { code: "202735", bannerDescription: "Spring 2027 CPS Quarter" };
  spring.courses[0]!.title = "Spring Computing";
  spring.sections[0]!.crn = "54001";
  await page.route("**/api/banner/terms", (route) => route.fulfill({ json: {
    terms: [{ code: "202710", name: "Fall 2026" }, { code: "202735", name: "Spring 2027 · CPS Quarter" }],
  } }));
  await page.route("**/api/banner/course?*", (route) => route.fulfill({ status: 502, json: { error: "Offline" } }));
  await page.route("**/api/catalog/*", (route) => route.fulfill({ json: route.request().url().endsWith("202735") ? spring : fall }));
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.user.v1", JSON.stringify({ version: 1, preferences: { selectedTermCode: "202710" } }));
  });
}

test("returning to a term resumes restrictions from IndexedDB while the catalog GET is stale", async ({ page }) => {
  const complete = cpsCatalog();
  complete.sections.push({ ...complete.sections[0]!, crn: "34088", sectionNumber: "02" });
  const partial = structuredClone(complete);
  partial.sections[1]!.restrictions = null;
  const stale = structuredClone(partial);
  stale.sections[0]!.restrictions = null;
  // Replay the original GET on both visits, as the browser can do for 60 seconds.
  await mockTermSwitch(page, stale);
  let passes = 0;
  await page.route("**/api/catalog/202710/details", async (route) => {
    passes += 1;
    if (passes === 2) {
      // Leave this pass in flight until the term change cancels it.
      await page.waitForRequest("**/api/catalog/202735");
      return route.abort();
    }
    const result = passes === 1 ? { catalog: partial, remaining: 1 } : { catalog: complete, remaining: 0 };
    await route.fulfill({ json: result });
  });

  await page.goto("/search?q=ITC%201000");
  const fall = page.getByRole("row", { name: /Computers and Society/ });
  await expect(fall).toContainText("Some sections are CPS only");
  await expect.poll(() => passes).toBe(2);
  const picker = page.getByLabel("Term", { exact: true });
  await picker.selectOption("202735");
  await expect(page.getByRole("row", { name: /Spring Computing/ })).toBeVisible();
  await picker.selectOption("202710");
  await expect(fall).toContainText(CPS_NOTE);
  await expect(page.getByText(/Loading this term's course descriptions/)).toHaveCount(0);
  expect(passes).toBe(3);
});

test("switching terms on a section follows the course and never reuses its CRN", async ({ page }) => {
  await mockTermSwitch(page, cpsCatalog());
  await page.goto("/section/202710/34087");
  await expect(page.getByRole("heading", { name: /Computers and Society/ })).toBeVisible();
  const picker = page.getByLabel("Term", { exact: true });
  await picker.selectOption("202735");
  await expect(page).toHaveURL(/\/course\/202735\/ITC\/1000$/);
  await expect(page.getByRole("heading", { name: "Spring Computing" })).toBeVisible();
  await expect(page.getByRole("link", { name: "54001", exact: true })).toBeVisible();
  await expect(picker).toHaveValue("202735");
  await picker.selectOption("202710");
  await expect(page).toHaveURL(/\/course\/202710\/ITC\/1000$/);
  await expect(page.getByRole("heading", { name: "Computers and Society" })).toBeVisible();
  await expect(page.getByRole("link", { name: "34087", exact: true })).toBeVisible();
  await expect(picker).toHaveValue("202710");
});
