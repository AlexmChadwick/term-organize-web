import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // These meeting times and CRNs come from the bundled Spring 2027 snapshot.
  await page.addInitScript(() => {
    const key = "term-organize.user.v1";
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ version: 1, preferences: { selectedTermCode: "202730" } }));
    }
  });
  await page.goto("/schedule");
});

async function addCourse(page: Page, code: string) {
  await page.getByLabel("Add a course").fill(code);
  await page.getByRole("button", { name: new RegExp(`^${code} ·`) }).click();
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: code }) });
  return row.getByRole("combobox", { name: "Section" });
}

test("apply an alternative generated week and keep the pinned section after reload", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await algorithms.selectOption("31308");
  await expect(databases).toHaveValue("");

  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText(/^Option 1 of /)).toBeVisible();
  const preview = page.getByText(/CS 3000 31308 · CS 3200 \d{5}/);
  const first = await preview.innerText();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^Option 2 of /)).toBeVisible();
  await expect(preview).not.toHaveText(first);
  const crn = (await preview.innerText()).match(/CS 3200 (\d{5})/)![1];
  await expect(databases).toHaveValue("");

  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(databases).toHaveValue(crn);
  await page.reload();
  await expect(algorithms).toHaveValue("31308");
  await expect(databases).toHaveValue(crn);
  await expect(page.locator(`a[href="/section/202730/${crn}"]`).getByText("CS 3200").first()).toBeVisible();
  await expect(page.getByText(/time conflict/)).toHaveCount(0);
});

test("show the overlap for conflicting pins and clear it when a section changes", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await algorithms.selectOption("33214");
  await databases.selectOption("37966");
  const warning = page.getByText("1 time conflict", { exact: true });
  const overlap = page.getByText(/CS 3000 overlaps CS 3200 .* Tue, Fri 1:35 .* 3:15 PM/);
  await expect(warning).toBeVisible();
  await expect(overlap).toBeVisible();

  const generate = page.getByRole("button", { name: "Generate schedules" });
  await generate.click();
  await expect(page.getByText("CS 3000 and CS 3200 always overlap")).toBeVisible();
  await expect(page.getByRole("button", { name: "Use this week" })).toHaveCount(0);

  await databases.selectOption("31060");
  await expect(warning).toHaveCount(0);
  await expect(overlap).toHaveCount(0);
  await page.reload();
  await expect(databases).toHaveValue("31060");
  await expect(warning).toHaveCount(0);
  await generate.click();
  await expect(page.getByText("1 schedule fit.")).toBeVisible();
  await expect(page.getByText("CS 3000 33214 · CS 3200 31060")).toBeVisible();
});

test("the weekly schedule scrolls independently and its meetings have visible keyboard focus", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  const section = await addCourse(page, "CS 3000");
  await section.selectOption("33214");
  const calendar = page.getByRole("region", { name: "Weekly schedule" });
  await calendar.focus();
  if (isMobile) {
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => calendar.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
  }
  for (const day of ["Tuesday", "Friday"]) {
    await page.keyboard.press("Tab");
    const meeting = calendar.getByRole("link", { name: new RegExp(day + " CS 3000") });
    await expect(meeting).toBeFocused();
    await expect(meeting).toHaveCSS("outline-style", "solid");
    await expect(meeting).toBeInViewport({ ratio: 0.95 });
  }
});
