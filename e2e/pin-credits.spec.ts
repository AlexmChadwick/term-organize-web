import { expect, test } from "@playwright/test";
import { sectionsFromBanner, stubCourses } from "../src/lib/banner";
import { emptyPlanFilters } from "../src/lib/user";

test("changing and clearing a pin updates the credit stepper without reloading", async ({ page }) => {
  const key = { subject: "CS", number: "8982" };
  const base = { subject: key.subject, courseNumber: key.number, courseTitle: "Readings" };
  const banner = [
    { ...base, courseReferenceNumber: "10001", creditHours: 1 },
    { ...base, courseReferenceNumber: "10002", creditHourLow: 2, creditHourHigh: 4, creditHours: 4 },
  ];
  const termCode = "202710";
  const catalog = {
    version: 1, term: { code: termCode, bannerDescription: "Fall 2026" }, generatedAt: 1, sectionsUpdatedAt: 1,
    subjects: [], campuses: [], attributes: [],
    courses: stubCourses(banner).courses.map((course) => ({ ...course, detailsLoaded: true })),
    sections: sectionsFromBanner(banner).map((section) => ({ ...section, restrictions: [] })),
  };
  await page.route(`**/api/catalog/${termCode}`, (route) => route.fulfill({ json: catalog }));
  const plan = {
    id: "schedule", name: "Fall", termCode, isPrimary: true, manualPinsMigrated: true,
    filters: emptyPlanFilters(), favoriteCombinations: [], selectedCRNs: ["10001"],
    courses: [{ key, pinnedCRN: "10001", credits: 1, isRequired: true, excludedCRNs: [], colorIndex: 0 }],
    createdAt: 1, updatedAt: 1,
  };
  await page.addInitScript((data) => localStorage.setItem("term-organize.user.v1", JSON.stringify(data)), {
    version: 1, preferences: { selectedTermCode: termCode }, plans: [plan],
  });
  await page.goto("/schedule");
  const section = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(section).toHaveValue("10001");
  await expect(page.getByRole("spinbutton", { name: /^Credits:/ })).toHaveCount(0);
  await section.selectOption("10002");
  await expect(page.getByRole("spinbutton", { name: "Credits: 2 (2 to 4)" })).toHaveValue("2");
  await section.selectOption("");
  await expect(page.getByRole("spinbutton", { name: "Credits: 2 (1 to 4)" })).toHaveValue("2");
});
