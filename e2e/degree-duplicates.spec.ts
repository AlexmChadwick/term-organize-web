import { expect, test } from "@playwright/test";

const header = "1 course appears more than once in this plan. Each copy still counts.";
const added = "Already in Fall 2026. Adding it again keeps both copies.";

test("duplicate zero-credit co-ops show both locations without a credit warning", async ({ page }) => {
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: {} }));
  await page.goto("/degree");
  await page.locator('input[type="file"]').setInputFiles({
    name: "coops.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(`Completed Courses:
      COOP 3946 (0.0 Hours) Co-op Work Experience
      Fall 2026 (0.0 Hours)
      COOP 3946 (0.0 Hours) Co-op Work Experience`),
  });
  await expect(page.getByText("1 course appears more than once in this plan.", { exact: true })).toBeVisible();
  await expect(page.getByText("Also planned in Fall 2026.", { exact: true })).toBeVisible();
  await expect(page.getByText("Already in your completed courses.", { exact: true })).toBeVisible();
  await expect(page.getByText(/Only copies with credit/)).toHaveCount(0);
});

test("duplicate degree-plan rows count and warn in light and dark", async ({ page }, testInfo) => {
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
            id: "plan-duplicates",
            name: "Audit",
            isPrimary: true,
            completed: [],
            terms: [
              {
                id: "fall-2026",
                season: "fall",
                year: 2026,
                courses: [
                  {
                    id: "row-cs-4973",
                    key: { subject: "CS", number: "4973" },
                    label: "CS 4973",
                    title: "CS 4973",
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
  await page.getByPlaceholder("CS 2500").fill("CS 4973");
  await page.getByRole("button", { name: "Add course" }).click();
  await expect(page.getByText(header)).toBeVisible();
  await expect(page.getByText(added)).toBeVisible();
  await expect(page.getByText("8 credits")).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 4973", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 4973 (2)", exact: true })).toBeVisible();
  const editor = page.locator("section.card").first();

  const light = testInfo.outputPath("degree-duplicates-light.png");
  await editor.screenshot({ path: light });

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByText(header)).toBeVisible();
  await expect(page.getByText(added)).toBeVisible();
  const dark = testInfo.outputPath("degree-duplicates-dark.png");
  await editor.screenshot({ path: dark });

  await page.getByRole("button", { name: "Remove", exact: true }).first().click();
  await expect(page.getByRole("link", { name: "CS 4973", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 4973 (2)", exact: true })).toHaveCount(0);
  await expect(page.getByText(header)).toHaveCount(0);
  await expect(page.getByText(added)).toHaveCount(0);
});

test("completed and planned copies keep independent credits and renumber after removal", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByPlaceholder("CS 2500").fill("CS 3000");
  await page.getByRole("button", { name: "Add completed" }).click();
  await page.getByRole("button", { name: "Add semester" }).click();
  await page.getByRole("button", { name: "Add course" }).click();

  const row = (name: string) => page.getByRole("listitem").filter({
    has: page.getByRole("link", { name, exact: true }),
  });
  const original = row("CS 3000");
  const copy = row("CS 3000 (2)");
  // A row added before the catalog loads can start with just the course code as its title.
  await original.getByRole("textbox").first().fill("Algorithms and Data");
  const copyTitle = copy.getByRole("textbox").first();
  await copyTitle.fill("Different title");
  await expect(page.getByText(header)).toHaveCount(0);
  await copyTitle.fill("Algorithms and Data");
  await expect(page.getByText(header)).toBeVisible();
  await expect(original).toContainText("Also planned in Fall");
  await expect(copy).toContainText("Already in your completed courses.");
  await copy.getByRole("textbox").last().fill("3");
  await expect(page.getByText("4 completed · 3 planned · 7 total credits")).toBeVisible();

  await page.reload();
  await expect(copy.getByRole("textbox").last()).toHaveValue("3");
  await original.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("0 completed · 3 planned · 3 total credits")).toBeVisible();
  await expect(original.getByRole("textbox").last()).toHaveValue("3");
  await expect(copy).toHaveCount(0);
  await expect(page.getByText(/Each copy still counts/)).toHaveCount(0);
});
