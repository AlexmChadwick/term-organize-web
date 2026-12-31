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

for (const first of ["empty refresh", "IndexedDB"]) {
  test(`a direct course URL keeps cached sections when ${first} arrives first`, async ({ page }) => {
    await page.route("**/seed", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
    await page.goto("/seed");
    await page.evaluate((catalog) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("term-organize", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("catalogs");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("catalogs", "readwrite");
        tx.objectStore("catalogs").put(catalog, catalog.term.code);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
    }), cpsCatalog());
    await mockTermSwitch(page, cpsCatalog());
    await page.route("**/api/catalog/202710", (route) => route.fulfill({ status: 404, json: {} }));

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    if (first === "empty refresh") {
      // Delay the real database connection until the empty response renders.
      await page.exposeFunction("waitForCatalog", () => gate);
      await page.addInitScript(() => {
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (name, version) => {
          const request = open(name, version);
          if (name === "term-organize") request.addEventListener("success", async (event) => {
            event.stopImmediatePropagation();
            await (window as Window & typeof globalThis & { waitForCatalog(): Promise<void> }).waitForCatalog();
            request.onsuccess?.call(request, event);
          });
          return request;
        };
      });
    }
    await page.route("**/api/banner/course?*", async (route) => {
      if (first === "IndexedDB") await gate;
      await route.fulfill({ json: { sections: [], coursePatch: {} } });
    });
    const response = page.waitForResponse("**/api/banner/course?*");
    await page.goto("/course/202710/ITC/1000");
    const grid = page.getByRole("grid", { name: "Sections" });
    if (first === "IndexedDB") {
      await expect(grid).toContainText("34087");
    } else {
      await response;
      await expect(page.getByText("Looking up ITC 1000…")).toBeVisible();
    }
    release();
    await response;
    await expect(page.getByText("Banner returned no sections. Showing the last known sections.")).toBeVisible();
    await expect(grid).toContainText("34087");
    await expect(grid).toContainText("5 of 20 open");
    await expect(grid).toContainText(CPS_NOTE);
    await expect(page.getByText("Seats refreshed from Banner.")).toHaveCount(0);
  });
}

test("a rejected section refresh keeps all visible rows and their last known seats", async ({ page }) => {
  const catalog = cpsCatalog();
  catalog.sections.push({ ...catalog.sections[0]!, crn: "34088", sectionNumber: "02" });
  await mockTermSwitch(page, catalog);
  const live = catalog.sections.map((section) => ({ ...section, seatsRemaining: 3 }));
  let duplicate = false;
  await page.route("**/api/banner/course?*", (route) => route.fulfill(duplicate
    ? { status: 502, json: { error: "Banner did not return unique sections." } }
    : { json: { sections: live, coursePatch: {} } }));
  await page.goto("/course/202710/ITC/1000");
  const success = page.getByText("Seats refreshed from Banner.");
  await expect(success).toBeVisible();
  duplicate = true;
  await page.getByRole("button", { name: "Refresh seats" }).click();
  await expect(page.getByText(/Banner did not return unique sections/)).toBeVisible();
  await expect(success).toHaveCount(0);
  const grid = page.getByRole("grid", { name: "Sections" });
  for (const section of live) {
    await expect(grid.getByRole("row").filter({ hasText: section.crn })).toContainText("3 of 20 open");
  }
  await grid.getByRole("link", { name: "34088" }).click();
  await expect(page).toHaveURL(/\/section\/202710\/34088$/);
  await expect(page.getByText("3 of 20 open")).toBeVisible();
});

test("an empty course lookup shows a failed catalog build and lets the user retry", async ({ page }) => {
  const catalog = cpsCatalog();
  await mockTermSwitch(page, catalog);
  const path = "/srv/example/data/built/term-202710.json";
  let failBuild!: () => void;
  const building = new Promise<void>((resolve) => { failBuild = resolve; });
  await page.route("**/api/catalog/202710", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 404, json: {} });
    await building;
    await route.fulfill({ status: 502, json: { error: `EACCES: permission denied, open '${path}'` } });
  });
  let retry = false;
  await page.route("**/api/banner/course?*", (route) => route.fulfill({
    json: retry ? { sections: catalog.sections, coursePatch: catalog.courses[0] } : { sections: [] },
  }));

  const build = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/catalog/202710"));
  const lookup = page.waitForResponse("**/api/banner/course?*");
  await page.goto("/course/202710/ITC/1000");
  await Promise.all([build, lookup]);
  await expect(page.getByText("Looking up ITC 1000…")).toBeVisible();
  failBuild();
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toHaveText("Couldn't download that term.");
  await expect(page.locator("body")).not.toContainText(path);
  retry = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("grid", { name: "Sections" })).toContainText("34087");
  await expect(alert).toHaveCount(0);
});

test("completed live CPS restrictions appear with the first seat update despite a pending catalog list", async ({ page }) => {
  const catalog = cpsCatalog();
  const live = { ...catalog.sections[0]!, seatsRemaining: 3 };
  catalog.sections[0]!.restrictions = [];
  catalog.sections[0]!.restrictionsPending = true;
  await mockTermSwitch(page, catalog);
  await page.route("**/api/catalog/202710/details", (route) => route.fulfill({ status: 502, json: {} }));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/banner/course?*", async (route) => {
    await gate;
    await route.fulfill({ json: { sections: [live], coursePatch: {} } });
  });

  await page.goto("/course/202710/ITC/1000");
  const grid = page.getByRole("grid", { name: "Sections" });
  await grid.getByText("Lecture 01").click();
  const details = page.getByRole("complementary", { name: "Section details" });
  await expect(details).toContainText("5 of 20 open");
  await expect(page.getByText(CPS_NOTE)).toHaveCount(0);

  // A retrying assertion alone would miss the render before applyLive updates the index.
  const readRenders = await page.getByRole("main").evaluateHandle((main, note) => {
    const renders: string[][] = [];
    const observer = new MutationObserver(() => {
      if (!main.querySelector('[role="grid"]')?.textContent?.includes("3 of 20 open")) return;
      const regions = ["header", '[role="grid"]', '[aria-label="Section details"]'];
      renders.push(regions.filter((selector) => !main.querySelector(selector)?.textContent?.includes(note)));
    });
    observer.observe(main, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      return renders;
    };
  }, CPS_NOTE);
  release();
  await expect(details).toContainText("3 of 20 open");
  await expect(details).toContainText(CPS_NOTE);
  const renders = await readRenders.evaluate((read) => read());
  expect(renders.length).toBeGreaterThan(0);
  for (const missingNotes of renders) expect(missingNotes).toEqual([]);
});

test("a delayed detail pass updates CPS eligibility and keeps live seats on both pages", async ({ page }) => {
  const catalog = cpsCatalog();
  const section = catalog.sections[0]!;
  section.seatsRemaining = 0;
  const updated = structuredClone(catalog);
  updated.courses[0]!.description = "Description from the detail pass";
  section.restrictions = [];
  section.restrictionsPending = true;
  catalog.courses[0]!.detailsLoaded = false;
  await mockTermSwitch(page, catalog);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/catalog/202710/details", async (route) => {
    await gate;
    await route.fulfill({ json: { catalog: updated, remaining: 0, filled: 1 } });
  });
  const grid = page.getByRole("grid", { name: "Sections" });
  let first = true;
  await page.route("**/api/banner/course?*", async (route) => {
    if (first) await grid.getByText("Full").waitFor();
    await route.fulfill({ json: { sections: [{ ...section, seatsRemaining: first ? 3 : 2 }], coursePatch: {} } });
  });
  await page.goto("/course/202710/ITC/1000");
  await expect(grid).toContainText("3 of 20 open");
  await grid.getByText("Lecture 01").click();
  await expect(page.getByText(CPS_NOTE)).toHaveCount(0);
  release();
  await expect(page.getByText("Description from the detail pass")).toBeVisible();
  const header = page.getByRole("main").locator("header");
  const details = page.getByRole("complementary", { name: "Section details" });
  await expect(header).toContainText(CPS_NOTE);
  await expect(grid).toContainText(CPS_NOTE);
  await expect(details).toContainText(CPS_NOTE);
  await expect(grid).toContainText("3 of 20 open");
  await expect(details).toContainText("3 of 20 open");
  // The wide section table scrolls within its wrapper, including the
  // visually hidden watch header. It must not widen the mobile viewport.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  // Another seat response can still carry the list from before recovery.
  first = false;
  await page.getByRole("button", { name: "Refresh seats" }).click();
  await expect(grid).toContainText("2 of 20 open");
  await expect(grid).toContainText(CPS_NOTE);
  await page.getByRole("link", { name: "34087" }).click();
  await expect(page).toHaveURL(/\/section\/202710\/34087$/);
  await expect(header).toContainText(CPS_NOTE);
  await expect(page.getByText("2 of 20 open")).toBeVisible();
});
