import { expect, test, type Page } from "@playwright/test";
import { emptyPreferences } from "@/lib/preferences";
import { section } from "@/lib/schedule/swift-fixtures";
import { emptyPlanFilters } from "@/lib/user";

async function openReadings(page: Page, pinned: boolean) {
  const key = { subject: "CS", number: "8982" };
  const wide = { ...section("10001", "CS", "8982", [1], 9, 10), creditLow: 1, creditHigh: 8 };
  const narrow = { ...wide, crn: "10002", creditLow: 2, creditHigh: 4, creditHours: 3 };
  const fractional = { ...wide, crn: "10003", creditLow: 1.25, creditHigh: 1.75 };
  await page.route("**/api/catalog/202710", (route) => route.fulfill({ json: {
    version: 1, term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 1, sectionsUpdatedAt: 1, subjects: [], attributes: [], campuses: [],
    courses: [{
      ...key, title: "Readings", description: "", minCredits: 1, maxCredits: 8, detailsLoaded: true,
      attributes: [], prereqs: null, coreqs: null, postreqs: [], specialTopics: false,
    }],
    sections: [wide, narrow, fractional],
  } }));
  await page.addInitScript((plan) => {
    if (localStorage.getItem("term-organize.user.v1")) return;
    localStorage.setItem("term-organize.user.v1", JSON.stringify({
      version: 1, preferences: { selectedTermCode: plan.termCode }, plans: [plan],
    }));
  }, {
    id: "credits", name: "Readings", termCode: "202710", isPrimary: true, manualPinsMigrated: true,
    courses: [{ key, pinnedCRN: pinned ? wide.crn : undefined, credits: 8, isRequired: true, colorIndex: 0, excludedCRNs: [] }],
    selectedCRNs: pinned ? [wide.crn] : [], filters: emptyPlanFilters(), favoriteCombinations: [],
    preferences: { ...emptyPreferences(), creditTarget: { lower: 4, upper: 4 } },
  });
  await page.goto("/schedule");
  const picker = page.getByRole("combobox", { name: "Section", exact: true });
  return { wide, narrow, fractional, picker };
}

test("a fractional-only section offers both labeled credit choices by keyboard", async ({ page }) => {
  const { picker, fractional } = await openReadings(page, true);
  await picker.selectOption(fractional.crn);
  const credits = page.getByRole("combobox", { name: /^Credits: .* \(1\.25 to 1\.75\)$/ });
  await expect(page.getByRole("spinbutton", { name: /^Credits:/ })).toHaveCount(0);
  await expect(credits.getByRole("option")).toHaveText(["1.25", "1.75"]);
  await expect(credits).toHaveValue("1.75");
  await credits.focus();
  await page.keyboard.press("ArrowUp");
  await expect(credits).toHaveValue("1.25");
  await expect(credits).toHaveAccessibleName("Credits: 1.25 (1.25 to 1.75)");
  await page.reload();
  await expect(credits).toHaveValue("1.25");
  await credits.press("ArrowDown");
  await expect(credits).toHaveValue("1.75");
  await expect(credits).toHaveAccessibleName("Credits: 1.75 (1.25 to 1.75)");
  expect(await credits.evaluate((field: HTMLSelectElement) => field.checkValidity())).toBe(true);
});

test("applying a generated section uses its credit limits without locking future weeks", async ({ page }) => {
  const { wide, narrow, picker } = await openReadings(page, false);
  await expect(picker).toHaveValue("");
  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText("1 schedule fit.")).toBeVisible();
  await expect(page.getByText(`CS 8982 ${narrow.crn}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(picker).toHaveValue(narrow.crn);
  await page.reload();
  const credits = page.getByRole("spinbutton", { name: "Credits: 4 (2 to 4)" });
  await expect(credits).toHaveValue("4");
  await expect(credits).toHaveAttribute("max", "4");
  await page.evaluate(() => {
    const key = "term-organize.user.v1";
    const data = JSON.parse(localStorage.getItem(key)!);
    data.plans[0].preferences.creditTarget = { lower: 8, upper: 8 };
    localStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  await expect(picker).toHaveValue(narrow.crn);
  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText("1 schedule fit.")).toBeVisible();
  await expect(page.getByText(`CS 8982 ${wide.crn}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(picker).toHaveValue(wide.crn);
  await expect(page.getByRole("spinbutton", { name: "Credits: 8 (1 to 8)" })).toHaveValue("8");
});

test("switching pins clamps the stepper and lets a four-credit week fit", async ({ page }) => {
  const { wide, narrow, picker } = await openReadings(page, true);
  await expect(page.getByRole("spinbutton", { name: "Credits: 8 (1 to 8)" })).toBeVisible();
  await picker.selectOption(narrow.crn);
  const credits = page.getByRole("spinbutton", { name: "Credits: 4 (2 to 4)" });
  await expect(credits).toHaveAttribute("min", "2");
  await expect(credits).toHaveAttribute("max", "4");
  await credits.fill("8");
  await expect(credits).toHaveValue("4");
  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText("1 schedule fit.")).toBeVisible();
  await picker.selectOption(wide.crn);
  await page.getByRole("spinbutton", { name: "Credits: 4 (1 to 8)" }).fill("7");
  await expect(page.getByRole("spinbutton", { name: "Credits: 7 (1 to 8)" })).toBeVisible();
});

test("variable-credit rows keep a chosen value in light and dark", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop screenshots only");
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.theme", "light");
    localStorage.setItem(
      "term-organize.user.v1",
      JSON.stringify({
        version: 1,
        preferences: { selectedTermCode: "202710" },
        degreePlans: [
          {
            id: "plan-credits",
            name: "Fixture",
            isPrimary: true,
            completed: [],
            terms: [
              {
                id: "fall-2026",
                season: "fall",
                year: 2026,
                courses: [
                  {
                    id: "readings",
                    key: { subject: "CS", number: "8982" },
                    label: "CS 8982",
                    title: "Readings",
                    credits: 4,
                    creditLow: 1,
                    creditHigh: 8,
                  },
                  {
                    id: "fundies",
                    key: { subject: "CS", number: "1800" },
                    label: "CS 1800",
                    title: "Discrete Structures",
                    credits: 4,
                  },
                ],
              },
            ],
            substitutions: [],
            courseEquivalences: [],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }),
    );
  });

  await page.goto("/degree");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  const stepper = page.getByRole("spinbutton", { name: "Credits: 4 (1 to 8)" });
  await expect(stepper).toBeVisible();
  await expect(page.getByRole("spinbutton")).toHaveCount(1);
  const semester = page.locator(".rounded-2xl", { has: page.getByRole("link", { name: "CS 8982" }) });
  await expect(semester.getByText("8 credits", { exact: true })).toBeVisible();

  await stepper.fill("2");
  const edited = page.getByRole("spinbutton", { name: "Credits: 2 (1 to 8)" });
  await expect(edited).toBeVisible();
  await expect(semester.getByText("6 credits", { exact: true })).toBeVisible();
  await expect(page.getByText("0 completed · 6 planned · 6 total credits")).toBeVisible();
  await edited.fill("9");
  await expect(page.getByRole("spinbutton", { name: "Credits: 8 (1 to 8)" })).toBeVisible();
  await expect(semester.getByText("12 credits", { exact: true })).toBeVisible();

  const light = testInfo.outputPath("variable-credits-light.png");
  await semester.screenshot({ path: light });

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("spinbutton", { name: "Credits: 8 (1 to 8)" })).toBeVisible();
  const dark = testInfo.outputPath("variable-credits-dark.png");
  await semester.screenshot({ path: dark });
});
