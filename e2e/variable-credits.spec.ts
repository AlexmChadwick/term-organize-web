import { expect, test } from "@playwright/test";

test("View Plan preserves fractional planned hours after loading the catalog and reloading", async ({ page }) => {
  await page.goto("/degree");
  await expect(page.getByLabel("Import PDF or text")).toBeEnabled();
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
  await expect(page.getByLabel("Import PDF or text")).toBeEnabled();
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

  await page.getByRole("button", { name: "Remove CS 3000 (2)", exact: true }).click();
  await expect(field("Title for CS 3000 (2)")).toHaveCount(0);
  await expect(field("Title for CS 3000")).toHaveValue("First title");
  await expect(first).toHaveValue("2");
  await expect(page.getByRole("button", { name: "Remove CS 3000", exact: true })).toBeVisible();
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
