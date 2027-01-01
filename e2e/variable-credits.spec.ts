import { expect, test, type Page } from "@playwright/test";
import { course, emptyPlan, term } from "@/lib/degree/swift-fixtures";
import { emptyPreferences } from "@/lib/preferences";
import { section } from "@/lib/schedule/swift-fixtures";
import { emptyPlanFilters } from "@/lib/user";

async function openReadings(
  page: Page,
  start: "wide" | "unselected" | "generated" | "autofill" | "first",
  narrowRange = { creditLow: 2, creditHigh: 4, creditHours: 3 },
) {
  const key = { subject: "CS", number: "8982" };
  const wide = { ...section("10001", "CS", "8982", [1], 9, 10), creditLow: 1, creditHigh: 8, restrictions: [] };
  const narrow = { ...wide, crn: "10002", ...narrowRange };
  const fractional = { ...wide, crn: "10003", creditLow: 1.25, creditHigh: 1.75 };
  const catalog = {
    version: 1, term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 1, sectionsUpdatedAt: 1, subjects: [], attributes: [], campuses: [],
    courses: [{
      ...key, title: "Readings", description: "", minCredits: 1, maxCredits: 8, detailsLoaded: true,
      attributes: [], prereqs: null, coreqs: null, postreqs: [], specialTopics: false,
    }],
    sections: [wide, narrow, fractional],
  };
  await page.route("**/api/catalog/202710", (route) => route.fulfill({ json: catalog }));
  const autofill = start === "autofill" || start === "first";
  const withDegree = start === "generated" || autofill;
  const initial = start === "generated" ? narrow : start === "wide" ? wide : null;
  const degree = emptyPlan("Readings");
  degree.terms = [term("fall", "fall", 2026, [{
    ...course("CS 8982", 8, "Readings"), crn: autofill ? narrow.crn : undefined, creditLow: 1, creditHigh: 8,
  }])];
  await page.addInitScript(({ plan, degreePlans, first }) => {
    if (localStorage.getItem("term-organize.user.v1")) return;
    localStorage.setItem("term-organize.user.v1", JSON.stringify({
      version: 1, preferences: { selectedTermCode: plan.termCode }, plans: first ? [] : [plan], degreePlans,
    }));
  }, { first: start === "first", degreePlans: withDegree ? [degree] : [], plan: {
    id: "credits", name: "Readings", termCode: "202710", isPrimary: true, manualPinsMigrated: true,
    courses: autofill ? [] : [{
      key, pinnedCRN: start === "wide" ? wide.crn : undefined, credits: 8, isRequired: true, colorIndex: 0, excludedCRNs: [],
    }],
    selectedCRNs: initial ? [initial.crn] : [], filters: emptyPlanFilters(), favoriteCombinations: [],
    preferences: { ...emptyPreferences(), creditTarget: { lower: withDegree ? 3 : 4, upper: 4 } },
  } });
  await page.goto("/schedule");
  const picker = page.getByRole("combobox", { name: "Section", exact: true });
  return { wide, narrow, fractional, picker, catalog };
}

test("a fractional-only section offers both labeled credit choices by keyboard", async ({ page }) => {
  const { picker, fractional } = await openReadings(page, "wide");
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

test("a saved 2.5-credit choice survives reload and a wider catalog on Schedule and Degree", async ({ page }) => {
  const { catalog } = await openReadings(page, "generated", { creditLow: 2.5, creditHigh: 2.75, creditHours: 2.75 });
  const credits = page.getByRole("combobox", { name: /^Credits: .* \(2\.5 to 2\.75\)$/ });
  await expect(credits).toHaveValue("2.75");
  await credits.selectOption("2.5");
  await expect(credits).toHaveValue("2.5");
  catalog.courses[0].minCredits = 0;
  catalog.sectionsUpdatedAt++;
  await page.reload();
  await expect(credits).toHaveValue("2.5");
  await page.getByRole("link", { name: "Degree", exact: true }).click();
  const degree = page.getByRole("spinbutton", { name: "Credits: 2.5 (0 to 8) for CS 8982" });
  await expect(degree).toHaveValue("2.5");
  expect(await degree.evaluate((field: HTMLInputElement) => field.checkValidity())).toBe(true);
  await degree.focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("spinbutton", { name: "Credits: 3 (0 to 8) for CS 8982" })).toHaveValue("3");
  await page.reload();
  const whole = page.getByRole("spinbutton", { name: "Credits: 3 (0 to 8) for CS 8982" });
  await expect(whole).toHaveValue("3");
});

for (const [key, credits, low, high, after] of [
  ["ArrowUp", 2.5, 1, 2.75, 2.5],
  ["ArrowDown", 2.5, 2.5, 4, 2.5],
  ["ArrowDown", 0.5, 0.5, 1, 0.5],
  ["ArrowUp", 0.5, 0.5, 1, 1],
  ["ArrowUp", 2.5, 0, 8, 3],
  ["ArrowDown", 4.5, 1, 3, 3],
  ["ArrowDown", 2.5, 0.5, 1, 1],
  ["ArrowUp", 0.5, 2, 4, 2],
  ["ArrowUp", 4.5, 1, 3, 4.5],
] as const) {
  test(`${key} from an imported ${credits} in a ${low} to ${high} range gives ${after}`, async ({ page }) => {
    await page.addInitScript((row) => {
      if (localStorage.getItem("term-organize.user.v1")) return;
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        version: 1,
        preferences: { selectedTermCode: "202710" },
        degreePlans: [{
          id: "plan-limits", name: "Audit", isPrimary: true, completed: [], substitutions: [], courseEquivalences: [], createdAt: 1, updatedAt: 1,
          terms: [{ id: "spring-2027", season: "spring", year: 2027, courses: [{
            id: "row-law", key: { subject: "LAW", number: "7934" }, label: "LAW 7934", title: "Seminar", ...row,
          }] }],
        }],
      }));
    }, { credits, creditLow: low, creditHigh: high, creditsFromImport: true });
    await page.goto("/degree");
    const field = (value: number) => page.getByRole("spinbutton", { name: `Credits: ${value} (${low} to ${high}) for LAW 7934` });
    const warning = page.getByText(/^Kept .* imported credits\./);
    await expect(field(credits)).toHaveValue(String(credits));
    await expect(warning).toHaveCount(1);
    await field(credits).focus();
    await page.keyboard.press(key);
    await expect(field(after)).toHaveValue(String(after));
    await expect(warning).toHaveCount(after === credits ? 1 : 0);
    if (after === credits) {
      await page.reload();
      await expect(field(credits)).toHaveValue(String(credits));
      await expect(warning).toHaveCount(1);
    }
  });
}

test("applying a generated section uses its credit limits without locking future weeks", async ({ page }) => {
  const { wide, narrow, picker } = await openReadings(page, "unselected");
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

test("Autofill creates the first schedule with the selected section and its credits", async ({ page }) => {
  const { narrow, picker } = await openReadings(page, "first");
  await page.getByRole("button", { name: /^Autofill / }).click();
  await expect(picker).toHaveValue(narrow.crn);
  await page.reload();
  await expect(picker).toHaveValue(narrow.crn);
  await expect(page.getByRole("spinbutton", { name: "Credits: 3 (2 to 4)" })).toHaveValue("3");
});

for (const pinned of [false, true]) {
  test(`editing a narrow ${pinned ? "pinned" : "generated"} section leaves both plans free to use a wider range`, async ({ page }) => {
    const { wide, narrow, picker } = await openReadings(page, pinned ? "autofill" : "generated");
    if (pinned) {
      await page.getByRole("button", { name: /^Autofill / }).click();
      await page.getByRole("spinbutton", { name: "Credits: 3 (2 to 4)" }).fill("4");
    }
    await expect(picker).toHaveValue(narrow.crn);
    await page.getByRole("spinbutton", { name: "Credits: 4 (2 to 4)" }).fill("3");
    if (pinned) {
      await picker.selectOption(wide.crn);
    } else {
      await page.getByRole("button", { name: "Generate schedules" }).click();
      await expect(page.getByText("Option 1 of 2")).toBeVisible();
      if (await page.getByText(`CS 8982 ${narrow.crn}`, { exact: true }).isVisible()) {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
      await expect(page.getByText(`CS 8982 ${wide.crn}`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Use this week" }).click();
    }
    await expect(picker).toHaveValue(wide.crn);
    await expect(page.getByRole("spinbutton", { name: "Credits: 3 (1 to 8)" })).toHaveValue("3");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0].courses[0]);
    expect(saved).toMatchObject({ credits: 3, creditLow: 1, creditHigh: 8 });
    expect(saved.pinnedCRN).toBe(pinned ? wide.crn : undefined);
    await page.getByRole("link", { name: "Degree", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "Credits: 3 (1 to 8) for CS 8982" })).toHaveValue("3");
  });
}

test("switching pins clamps the stepper and lets a four-credit week fit", async ({ page }) => {
  const { wide, narrow, picker } = await openReadings(page, "wide");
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

test("View Plan preserves fractional planned hours after loading the catalog and reloading", async ({ page }) => {
  await page.goto("/degree");
  await page.locator('input[type="file"]').setInputFiles({
    name: "hours.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Hours\nSpring 2027 (1.5 Hours)\nARTD 3000 (1.5 Hours) Studio"),
  });
  const total = page.getByText("0 completed · 1.5 planned · 1.5 total credits");
  const warning = page.getByText(/Kept 1\.5 imported credits.*1 to 4/);
  await expect(total).toBeVisible();
  await expect(warning).toBeVisible();
  await page.reload();
  await expect(warning).toBeVisible();
  await expect(total).toBeVisible();
  const credits = page.getByRole("spinbutton", { name: "Credits: 1.5 (1 to 4) for ARTD 3000" });
  await expect(credits).toHaveAccessibleDescription(/Kept 1\.5 imported credits.*1 to 4/);
  await credits.fill("3");
  await expect(warning).toHaveCount(0);
  await expect(page.getByText("0 completed · 3 planned · 3 total credits")).toBeVisible();
});

test("repeated fixed-credit fields name the copy and describe only its own warning", async ({ page }) => {
  await page.goto("/degree");
  await page.getByLabel("Import PDF or text").setInputFiles({
    name: "copies.txt",
    mimeType: "text/plain",
    buffer: Buffer.from([
      "Plan Name: Credits", "Completed Courses:", "Elective (4 Hours) Studio",
      "Spring 2027 (13 Hours)",
      "CS 3000 (2 Hours) First title", "CS 3000 (3 Hours) Second title",
      "Elective (4 Hours) Seminar", "Elective (4 Hours) Workshop",
    ].join("\n")),
  });
  const field = (name: string) => page.getByRole("textbox", { name, exact: true });
  await expect(field("Title for CS 3000")).toHaveValue("First title");
  await expect(field("Title for CS 3000 (2)")).toHaveValue("Second title");
  const first = field("Credits for CS 3000");
  const second = field("Credits for CS 3000 (2)");
  await expect(first).toHaveAccessibleDescription("Kept 2 imported credits. The catalog lists 4 credits. Review this row.");
  await expect(second).toHaveAccessibleDescription("Kept 3 imported credits. The catalog lists 4 credits. Review this row.");
  await second.fill("4");
  await expect(second).toHaveAccessibleDescription("");
  await expect(first).toHaveAccessibleDescription(/Kept 2 imported credits/);

  await expect(field("Title for Elective")).toHaveValue("Studio");
  await expect(field("Title for Elective (2)")).toHaveValue("Seminar");
  await expect(field("Title for Elective (3)")).toHaveValue("Workshop");
  await field("Credits for Elective (2)").fill("3");
  await expect(field("Credits for Elective")).toHaveValue("4");
  await expect(field("Credits for Elective (2)")).toHaveValue("3");
  await expect(field("Credits for Elective (3)")).toHaveValue("4");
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
