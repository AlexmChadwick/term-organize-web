import { expect, test } from "@playwright/test";

test("arrow keys move search results and sections only while that list is focused", async ({ page }) => {
  await page.goto("/search?q=cs");
  const results = page.getByRole("grid", { name: "Search results" });
  const options = results.getByRole("row");
  await expect(options.first()).toBeVisible();
  await expect(results.getByRole("row", { selected: true })).toHaveCount(0);

  const search = page.getByRole("textbox", { name: "Search", exact: true });
  await search.focus();
  await page.keyboard.press("ArrowDown");
  await expect(results.getByRole("row", { selected: true })).toHaveCount(0);

  const filters = page.getByRole("button", { name: /^Filters/ });
  await filters.click();
  await expect(filters).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("radio", { name: "Undergrad", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(results.getByRole("row", { selected: true })).toHaveCount(0);

  await expect(page.getByRole("radio", { name: "Grad", exact: true })).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "All", exact: true })).toBeChecked();
  const monday = page.getByRole("button", { name: "Monday" });
  await monday.click();
  await expect(monday).toHaveAttribute("aria-pressed", "true");
  await monday.click();

  const first = options.first();
  const second = options.nth(1);
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(first).toBeFocused();
  const details = page.getByRole("complementary", { name: "Course details" });
  const firstTitle = (await details.getByRole("heading").textContent()) ?? "";
  expect(firstTitle.length).toBeGreaterThan(0);

  await page.keyboard.press("ArrowDown");
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(second).toBeFocused();
  await expect(first).toHaveAttribute("tabindex", "-1");
  await expect(second).toHaveAttribute("tabindex", "0");
  await expect(details.getByRole("heading")).not.toHaveText(firstTitle);
  await expect(second).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(second.getByRole("link")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(details.getByRole("link")).toBeFocused();

  await search.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(search).toBeFocused();

  await page.getByRole("radio", { name: "Grad", exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(second).toHaveAttribute("aria-selected", "true");

  await page.goto("/course/202710/CS/1800");
  const grid = page.getByRole("grid", { name: "Sections" });
  await expect(grid).toBeVisible();
  await expect(page.getByText(/Seats refreshed from Banner|Showing the snapshot until Banner answers/)).toBeVisible();
  const body = grid.getByRole("row").filter({ has: page.getByRole("gridcell") });
  await expect(body.nth(1)).toBeVisible();
  await expect(grid.getByRole("row", { selected: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Add to schedule" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(grid.getByRole("row", { selected: true })).toHaveCount(0);

  const sectionDetails = page.getByRole("complementary", { name: "Section details" });
  await body.nth(0).getByRole("gridcell").nth(1).click();
  await expect(body.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(body.nth(0)).toBeFocused();
  const firstCrn = (await sectionDetails.getByText(/^CRN /).textContent()) ?? "";

  await page.keyboard.press("ArrowDown");
  await expect(body.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(body.nth(1)).toBeFocused();
  await expect(sectionDetails.getByText(/^CRN /)).not.toHaveText(firstCrn);
  await expect(body.nth(1)).toBeInViewport();

  const watch = body.nth(1).getByRole("button", { name: /^Watch seats for CRN/ });
  await watch.focus();
  await page.keyboard.press("Enter");
  await expect(watch).toBeFocused();
  await expect(watch).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(watch).toHaveAttribute("aria-pressed", "false");
  await expect(watch).toBeFocused();

  await body.nth(1).getByRole("link").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(body.nth(1)).toHaveAttribute("aria-selected", "true");

  await page.getByRole("button", { name: "Refresh seats" }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(body.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Refresh seats" })).toBeFocused();
});

test("import file controls take keyboard focus and outline their labels", async ({ page }) => {
  await page.goto("/degree");
  const newPlan = page.getByRole("button", { name: "New plan" });
  await expect(newPlan).toBeEnabled();
  await newPlan.focus();
  await page.keyboard.press("Tab");
  await expect(page.locator('input[type="file"]')).toBeFocused();
  const degreeLabel = page.locator("label", { hasText: "Import PDF or text" });
  await expect(degreeLabel).toHaveCSS("outline-style", "solid");
  await expect(degreeLabel).toHaveCSS("outline-width", "2px");

  await page.goto("/settings");
  const exportJson = page.getByRole("button", { name: "Export JSON" });
  await expect(exportJson).toBeEnabled();
  await exportJson.focus();
  await page.keyboard.press("Tab");
  await expect(page.locator('input[type="file"]')).toBeFocused();
  const settingsLabel = page.locator("label", { hasText: "Import JSON" });
  await expect(settingsLabel).toHaveCSS("outline-style", "solid");
  await expect(settingsLabel).toHaveCSS("outline-width", "2px");
});
