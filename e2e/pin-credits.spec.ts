import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { sectionsFromBanner, stubCourses, type BannerSection } from "../src/lib/banner";
import { course, emptyPlan, term } from "../src/lib/degree/swift-fixtures";
import type { DegreePlan } from "../src/lib/requirements";
import { emptyPlanFilters, type PlanCourse, type SchedulePlan } from "../src/lib/user";

const key = { subject: "CS", number: "8982" };
const base = { subject: key.subject, courseNumber: key.number, courseTitle: "Readings" };

async function catalogFor(page: Page, termCode: string, banner: BannerSection[]) {
  const catalog = {
    version: 1, term: { code: termCode, bannerDescription: termCode }, generatedAt: 1, sectionsUpdatedAt: 1,
    subjects: [], campuses: [], attributes: [],
    courses: stubCourses(banner).courses.map((course) => ({ ...course, detailsLoaded: true })),
    sections: sectionsFromBanner(banner).map((section) => ({ ...section, restrictions: [] })),
  };
  await page.route(`**/api/catalog/${termCode}`, (route) => route.fulfill({ json: catalog }));
}

function schedule(termCode: string, choice: Partial<PlanCourse> = {}): SchedulePlan {
  return {
    id: termCode, name: termCode, termCode, isPrimary: true, manualPinsMigrated: true,
    filters: emptyPlanFilters(), favoriteCombinations: [], selectedCRNs: choice.pinnedCRN ? [choice.pinnedCRN] : [],
    courses: [{ key, isRequired: true, excludedCRNs: [], colorIndex: 0, ...choice }],
    createdAt: 1, updatedAt: 1,
  };
}

async function seed(page: Page, plans: SchedulePlan[], degreePlans: DegreePlan[] = [], selectedTermCode = "202710") {
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: {} }));
  await page.addInitScript((data) => {
    if (!localStorage.getItem("term-organize.user.v1")) localStorage.setItem("term-organize.user.v1", JSON.stringify(data));
  }, { version: 1, preferences: { selectedTermCode }, plans, degreePlans });
}

for (const saved of ["padded", "missing"]) {
  test(`the week, exports and upcoming classes include a pin with a ${saved} selection`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-16T09:00:00-05:00"));
    const meeting = { beginTime: "1000", endTime: "1100", startDate: "09/01/2026", endDate: "12/15/2026" };
    await catalogFor(page, "202710", [
      { ...base, courseReferenceNumber: "10001", creditHours: 1 },
      { ...base, courseReferenceNumber: "10002", creditHours: 4, meetingsFaculty: [{ meetingTime: { ...meeting, monday: true } }] },
      { ...base, courseNumber: "2500", courseReferenceNumber: "10003", meetingsFaculty: [{ meetingTime: { ...meeting, tuesday: true } }] },
    ]);
    const plan = schedule("202710", { pinnedCRN: "10001" });
    plan.courses.push({ ...plan.courses[0]!, pinnedCRN: " 10002 ", colorIndex: 1 });
    if (saved === "padded") plan.selectedCRNs.push(" 10002 ");
    plan.selectedCRNs.push("10003"); // A selection without a course row stays visible until removed.
    await seed(page, [plan]);
    await page.goto("/schedule");
    await expect(page.getByText("Schedule total · 5 credits")).toBeVisible();
    const block = page.locator('.week a[href="/section/202710/10002"] .week-block');
    await expect.soft(block).toHaveCSS("border-top-color", "rgb(255, 149, 0)", { timeout: 3000 });
    await expect(page.locator('.week a[href="/section/202710/10003"] .week-block')).toBeVisible();

    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => { document.body.dataset.copied = value; },
      } });
      const draw = CanvasRenderingContext2D.prototype.fillText;
      const labels: string[] = [];
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
        if (text.startsWith("CS ")) {
          labels.push(text);
          document.body.dataset.drawn = labels.join(", ");
        }
        draw.call(this, text, x, y);
      };
    });
    await page.getByRole("button", { name: "Copy CRNs" }).click();
    await expect.soft(page.locator("body")).toHaveAttribute("data-copied", "10001, 10002, 10003", { timeout: 1000 });
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export .ics" }).click();
    const file = await download;
    const calendar = await readFile(await file.path(), "utf8");
    expect.soft(calendar).toContain("CRN 10002");
    expect(calendar).toContain("CRN 10003");
    const image = page.waitForEvent("download");
    await page.getByRole("button", { name: "Share image" }).click();
    expect((await image).suggestedFilename()).toMatch(/\.png$/);
    await expect.soft(page.locator("body")).toHaveAttribute("data-drawn", "CS 8982, CS 2500", { timeout: 1000 });
    await page.goto("/");
    await expect(page.getByRole("link", { name: /CS 8982 · today/ })).toHaveAttribute("href", "/section/202710/10002", { timeout: 5000 });
    for (const crn of ["10002", "10003"]) {
      await page.goto(`/section/202710/${crn}`);
      await expect(page.getByRole("status").filter({ hasText: "On your week" })).toBeVisible();
    }
  });
}

test("changing and clearing a pin updates the credit stepper without reloading", async ({ page }) => {
  await catalogFor(page, "202710", [
    { ...base, courseReferenceNumber: "10001", creditHours: 1 },
    { ...base, courseReferenceNumber: "10002", creditHourLow: 2, creditHourHigh: 4, creditHours: 4 },
  ]);
  await seed(page, [schedule("202710", { pinnedCRN: "10001", credits: 1 })]);
  await page.goto("/schedule");
  const section = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(section).toHaveValue("10001");
  await expect(page.getByRole("spinbutton", { name: /^Credits:/ })).toHaveCount(0);
  await section.selectOption("10002");
  await expect(page.getByRole("spinbutton", { name: "Credits: 2 (2 to 4)" })).toHaveValue("2");
  await section.selectOption("");
  await expect(page.getByRole("spinbutton", { name: "Credits: 2 (1 to 4)" })).toHaveValue("2");
});

test("both fractional endpoints are selectable by keyboard and persist", async ({ page }) => {
  await catalogFor(page, "202710", [
    { ...base, courseReferenceNumber: "10001", creditHourLow: 0.25, creditHourHigh: 0.75 },
  ]);
  await seed(page, [schedule("202710")]);
  await page.goto("/schedule");
  const credits = page.getByRole("combobox", { name: /^Credits:/ });
  await expect(credits).toHaveValue("0.25");
  for (const [key, value] of [["ArrowDown", "0.75"], ["ArrowUp", "0.25"]]) {
    await credits.press(key);
    await expect(credits).toHaveAccessibleName(`Credits: ${value} (0.25 to 0.75)`);
    await page.reload();
    await expect(credits).toHaveValue(value);
  }
});

test("degree summaries show clean decimal totals after entering tenths", async ({ page }) => {
  await catalogFor(page, "202710", []);
  const plan = emptyPlan("Decimal totals");
  plan.completed = [course("CS 2500", 0.1), course("CS 2501", 0.7)];
  plan.terms = [term("fall", "fall", 2026, [course("CS 8982", 0.1), course("CS 8983", 1)])];
  await seed(page, [], [plan]);
  await page.goto("/degree");
  await page.getByLabel("Credits for CS 8983").fill("0.2");
  await expect(page.getByText("0.3 credits", { exact: true })).toBeVisible();
  await expect(page.getByText("0.8 completed · 0.3 planned · 1.1 total credits")).toBeVisible();
});

test("new and existing degree plans use the schedule's own term and generated section", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-15T12:00:00-05:00"));
  await catalogFor(page, "202710", [
    { ...base, courseReferenceNumber: "10001", creditHours: 4 },
    { ...base, courseReferenceNumber: "10002", creditHours: 1 },
  ]);
  await catalogFor(page, "202730", [
    { ...base, courseReferenceNumber: "10002", creditHourLow: 1, creditHourHigh: 3, creditHours: 2 },
  ]);
  const fall = schedule("202710");
  fall.selectedCRNs = ["10002"];
  await seed(page, [fall, schedule("202730", { creditLow: 1, creditHigh: 3 })]);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const total = page.getByText("0 completed · 3 planned · 3 total credits");
  await expect(total).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "Credits: 2 (1 to 3)" })).toHaveValue("2");
  await page.getByRole("button", { name: "Autofill from schedules" }).click();
  await expect(page.getByText("Updated matching semesters from your primary schedules.")).toBeVisible();
  await expect(total).toBeVisible();
  await expect(page.getByRole("link", { name: /CS 8982/ })).toHaveCount(2);
});

test("an ended schedule causes no request, missing catalog warning or degree edit", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-27T12:00:00-05:00"));
  await catalogFor(page, "202730", []);
  let requests = 0;
  await page.route("**/api/catalog/202710", (route) => {
    requests++;
    return route.fulfill({ status: 503 });
  });
  const plan = emptyPlan("Existing");
  plan.completed = [course("CS 8982", 0)];
  await seed(page, [schedule("202710", { credits: 4 })], [plan], "202730");
  await page.goto("/degree");
  await page.getByRole("button", { name: "Autofill from schedules" }).press("Enter");
  await expect(page.getByRole("status")).toHaveText("No current or upcoming primary schedules have courses to add.");
  expect(requests).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).degreePlans)).toEqual([plan]);
});

test("keyboard autofill announces unavailable catalogs and keeps saved credits consistent on reload", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-27T12:00:00-05:00"));
  await catalogFor(page, "202710", []);
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/catalog/202730", async (route) => {
    await pending.promise;
    await route.fulfill({ status: 503 });
  });
  const plan = emptyPlan("Saved range");
  plan.terms = [term("spring", "spring", 2027, [{ ...course("CS 8982", 2), creditLow: 1, creditHigh: 3 }])];
  await seed(page, [schedule("202730", { credits: 4 })], [plan]);
  await page.goto("/degree");
  const status = page.getByRole("status");
  const action = page.getByRole("button", { name: "Autofill from schedules" });
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(status).toBeEmpty();
  await action.press("Enter");
  await expect(action).toBeFocused();
  await expect(action).toHaveAttribute("aria-busy", "true");
  await expect(action).toBeDisabled();
  await expect(status).toContainText("Loading schedule catalogs");
  pending.resolve();
  await expect(status).toContainText("Some catalogs were unavailable, so some courses may be missing. Check credits, then autofill again later.");
  await expect(action).toHaveAttribute("aria-busy", "false");
  await expect(action).toBeFocused();

  const verifyCredits = async () => {
    await expect(page.getByText("0 completed · 3 planned · 3 total credits")).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "Credits: 3 (1 to 3)" })).toHaveValue("3");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
    expect(saved.degreePlans[0].terms[0].courses[0]).toMatchObject({ credits: 3, creditLow: 1, creditHigh: 3 });
    expect(saved.plans[0].courses[0].credits).toBe(4);
  };
  await verifyCredits();
  await page.reload();
  await verifyCredits();
});

const fourCredits = { ...base, courseReferenceNumber: "10001", creditHours: 4 };
const oneCreditLive = {
  coursePatch: { title: "Live readings", minCredits: 1, maxCredits: 1, defaultCredits: 1 },
  sections: sectionsFromBanner([{ ...fourCredits, creditHours: 1 }]),
};

async function savedHours(page: Page) {
  return page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem("term-organize.user.v1")!);
    return {
      schedules: data.plans.map((plan: SchedulePlan) => plan.courses[0]!.credits),
      semesters: data.degreePlans[0].terms.map((item: DegreePlan["terms"][number]) => item.courses[0]!.credits),
    };
  });
}

for (const first of ["catalog", "live course"]) {
  test(`direct course load saves the live credits when the ${first} arrives first`, async ({ page }) => {
    const plan = emptyPlan("Spring");
    plan.terms = [term("spring", "spring", 2027, [course("CS 8982", 4)])];
    await seed(page, [schedule("202730", { credits: 4 })], [plan], "202730");
    const release = Promise.withResolvers<void>();
    await catalogFor(page, "202730", [fourCredits]);
    await page.route("**/api/catalog/202730", async (route) => {
      if (first !== "catalog") await release.promise;
      await route.fallback();
    });
    await page.route("**/api/banner/course?term=202730&*", async (route) => {
      if (first === "catalog") await release.promise;
      await route.fulfill({ json: oneCreditLive });
    });
    await page.goto("/course/202730/CS/8982");
    await expect(page.getByRole("heading", { name: first === "catalog" ? "Readings" : "Live readings" })).toBeVisible();
    release.resolve();
    await expect(page.getByText("Seats refreshed from Banner.")).toBeVisible();
    await expect.poll(() => savedHours(page), { timeout: 8000 }).toEqual({ schedules: [1], semesters: [1] });
  });
}

test("a late Summer A course response cannot change the full summer catalog or saved credits", async ({ page, isMobile }) => {
  const plan = emptyPlan("Summer");
  plan.terms = [
    term("a", "summerA", 2027, [course("CS 8982", 4)]),
    term("full", "summerFull", 2027, [course("CS 8982", 4)]),
  ];
  await seed(page, [schedule("202740", { credits: 4 }), schedule("202750", { credits: 4 })], [plan], "202740");
  await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [
    { code: "202740", name: "Summer A" }, { code: "202750", name: "Summer Full" },
  ] } }));
  await catalogFor(page, "202740", [fourCredits]);
  await catalogFor(page, "202750", [{ ...fourCredits, courseTitle: "Full summer readings" }]);
  const release = Promise.withResolvers<void>();
  const live = "**/api/banner/course?term=202740&*";
  await page.route(live, async (route) => {
    await release.promise;
    await route.fulfill({ json: oneCreditLive });
  });
  await page.goto("/schedule");
  const request = page.waitForRequest(live);
  await page.getByRole("link", { name: "CS 8982" }).click();
  await request;
  await expect(page.getByRole("grid", { name: "Sections" })).toBeVisible();
  const scheduleLink = page.getByRole("link", { name: "Schedule", exact: true });
  if (isMobile) {
    // The offscreen Watch header must stay inside the scrollable sections table.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await scheduleLink.tap();
  } else {
    await scheduleLink.click();
  }
  await expect(page.getByRole("heading", { name: "Schedule", exact: true })).toBeVisible();
  await page.locator("#term-select").selectOption("202750");
  const full = page.getByText("Full summer readings", { exact: true });
  await expect(full).toBeVisible();
  const response = page.waitForResponse(live);
  release.resolve();
  await (await response).finished();
  await page.getByRole("link", { name: "Degree", exact: true }).press("Enter");
  await expect(page.getByText("0 completed · 8 planned · 8 total credits")).toBeVisible({ timeout: 8000 });
  expect(await savedHours(page)).toEqual({ schedules: [4, 4], semesters: [4, 4] });
  await page.getByRole("link", { name: "Schedule", exact: true }).press("Enter");
  await expect(full).toBeVisible();
});

test("changing a generated week keeps the section, controls, total and imported hours together", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-27T12:00:00-05:00"));
  const open = { ...base, seatsAvailable: 5, maximumEnrollment: 10 };
  await catalogFor(page, "202730", [
    { ...open, courseReferenceNumber: "10001", creditHourLow: 2, creditHourHigh: 4, creditHours: 4,
      meetingsFaculty: [{ meetingTime: { monday: true, beginTime: "1000", endTime: "1100" } }] },
    { ...open, courseReferenceNumber: "10002", creditHours: 1,
      meetingsFaculty: [{ meetingTime: { tuesday: true, beginTime: "1000", endTime: "1100" } }] },
  ]);
  const spring = schedule("202730");
  spring.selectedCRNs = ["10002"];
  await seed(page, [spring], [], "202730");
  await page.goto("/schedule");
  const section = page.getByRole("combobox", { name: "Section", exact: true });
  const stepper = page.getByRole("spinbutton", { name: /^Credits:/ });
  await expect(section).toHaveValue("10002");
  await expect(stepper).toHaveCount(0);
  await expect(page.getByText("1 credit", { exact: true })).toBeVisible();
  await expect(page.getByText("Schedule total · 1 credit")).toBeVisible();
  const degree = page.getByRole("link", { name: "Degree", exact: true });
  await degree.press("Enter");
  await page.getByRole("button", { name: "New plan" }).click();
  await expect(page.getByText("0 completed · 1 planned · 1 total credits")).toBeVisible();
  const savedRows = () => page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).degreePlans[0].terms[0].courses);
  const [{ id }] = await savedRows();

  await page.getByRole("link", { name: "Schedule", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Generate schedules" }).click();
  const preview = page.getByText(/^CS 8982 1000[12]$/);
  if ((await preview.innerText()).includes("10002")) await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(preview).toHaveText("CS 8982 10001");
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(section).toHaveValue("10001");
  await expect(stepper).toHaveAccessibleName("Credits: 4 (2 to 4)");
  await expect(stepper).toHaveAttribute("min", "2");
  await expect(stepper).toHaveAttribute("max", "4");
  await expect(page.getByText("Schedule total · 4 credits")).toBeVisible();
  await stepper.press("ArrowDown");
  await expect(page.getByText("Schedule total · 3 credits")).toBeVisible();
  await page.reload();
  await expect(stepper).toHaveValue("3");
  await degree.press("Enter");
  await page.getByRole("button", { name: "Autofill from schedules" }).click();
  await expect(page.getByText("0 completed · 3 planned · 3 total credits")).toBeVisible();
  expect(await savedRows()).toMatchObject([{ id, crn: "10001", credits: 3, creditLow: 2, creditHigh: 4 }]);
  expect(await savedHours(page)).toEqual({ schedules: [3], semesters: [3] });
});
