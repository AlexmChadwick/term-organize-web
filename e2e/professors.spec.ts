import { expect, test } from "@playwright/test";
import { section } from "../src/lib/schedule/swift-fixtures";

test("directory initials, search and profile links preserve Unicode names", async ({ page }) => {
  const name = "Cafe\u0301 100%, 👩🏽‍🔬";
  const display = "👩🏽‍🔬 Cafe\u0301 100%";
  const sections = [name, "講師"].map((instructor, i) => ({
    ...section(String(10000 + i), "CS", "1000", [1], 9, 10, { instructors: [instructor] }),
    restrictions: [],
  }));
  await page.route("**/api/catalog/202730", (route) => route.fulfill({
    json: {
      term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
      version: 1, generatedAt: 1, sectionsUpdatedAt: 1,
      sections, courses: [], subjects: [], attributes: [], campuses: [],
    },
  }));

  await page.goto("/professors");
  const query = page.getByPlaceholder("Search by name");
  await expect(page.getByText("講師", { exact: true })).toBeVisible();
  await query.fill("CAFE");
  await expect(page.getByText("講師", { exact: true })).toHaveCount(0);
  const profile = page.getByRole("link").filter({ hasText: display });
  await expect(profile.getByText("👩🏽‍🔬", { exact: true })).toBeVisible();
  await query.fill("Café");
  await profile.click();
  await expect(page.getByRole("heading", { name: display })).toBeVisible();
});
