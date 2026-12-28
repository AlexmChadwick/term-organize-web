import { expect, test, type Page } from "@playwright/test";
import { sectionsFromBanner, stubCourses, type BannerSection } from "../src/lib/banner";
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

async function seed(page: Page, plans: SchedulePlan[]) {
  await page.addInitScript((data) => {
    if (!localStorage.getItem("term-organize.user.v1")) localStorage.setItem("term-organize.user.v1", JSON.stringify(data));
  }, { version: 1, preferences: { selectedTermCode: "202710" }, plans });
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
