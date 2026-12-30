import { expect, test } from "@playwright/test";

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

test("schedule and degree inputs sort reversed bounds and offer both fractional endpoints", async ({ page }) => {
  const choices = [
    { number: "1000", low: 4, high: 1, credits: 3 },
    { number: "2000", low: 0.25, high: 0.75, credits: 0.25 },
  ];
  const catalog = {
    version: 1, term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 1, sectionsUpdatedAt: 1, sections: [], subjects: [], attributes: [], campuses: [],
    courses: choices.map(({ number, low, high }) => ({
      subject: "ITC", number, title: "Fixture " + number, minCredits: low, maxCredits: high,
      description: "", postreqs: [], attributes: [], detailsLoaded: true, specialTopics: false,
    })),
  };
  await page.route("**/api/catalog/202710", (route) => route.fulfill({ json: catalog }));
  await page.route("**/api/banner/**", (route) => route.fulfill({ json: {} }));
  await page.addInitScript((ranges) => {
    if (localStorage.getItem("term-organize.user.v1")) return;
    const rows = ranges.map(({ number, low, high, credits }) => ({
      key: { subject: "ITC", number }, creditLow: low, creditHigh: high, credits,
    }));
    localStorage.setItem("term-organize.user.v1", JSON.stringify({
      version: 1, preferences: { selectedTermCode: "202710" },
      plans: [{
        id: "schedule", termCode: "202710", name: "Fall", isPrimary: true, selectedCRNs: [], favoriteCombinations: [],
        courses: rows.map((row, colorIndex) => ({ ...row, colorIndex, isRequired: true, excludedCRNs: [] })),
        filters: {}, createdAt: 1, updatedAt: 1,
      }],
      degreePlans: [{
        id: "degree", name: "Fixture", isPrimary: true, completed: [], createdAt: 1, updatedAt: 1,
        terms: [{ id: "fall", season: "fall", year: 2026, courses: rows.map((row) => ({
          ...row, id: row.key.number, label: "ITC " + row.key.number, title: "Fixture " + row.key.number,
        })) }],
      }],
    }));
  }, choices);

  for (const path of ["/schedule", "/degree"]) {
    await page.goto(path);
    const schedule = path === "/schedule";
    const whole = page.getByRole("spinbutton", { name: /Credits: \d \(1 to 4\)/ });
    const fraction = page.getByRole("combobox", { name: /Credits: 0\.\d+ \(0.25 to 0.75\)/ });
    await expect(whole).toHaveAttribute("min", "1");
    await expect(whole).toHaveAttribute("max", "4");
    await expect(whole).toHaveValue(schedule ? "3" : "1");
    await expect(fraction).toHaveValue(schedule ? "0.25" : "0.75");
    await expect(fraction.locator("option")).toHaveText(["0.25", "0.75"]);
    await whole.fill(schedule ? "1" : "4");
    await fraction.selectOption(schedule ? "0.75" : "0.25");
    await expect(whole).toHaveValue(schedule ? "1" : "4");
    await expect(fraction).toHaveValue(schedule ? "0.75" : "0.25");
    expect(await whole.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(true);
  }
  await page.goto("/schedule");
  await expect(page.getByRole("spinbutton", { name: "Credits: 4 (1 to 4)" })).toHaveValue("4");
  await expect(page.getByRole("combobox", { name: "Credits: 0.25 (0.25 to 0.75)" })).toHaveValue("0.25");
});
