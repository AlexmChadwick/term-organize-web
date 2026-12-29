import { expect, test, type Locator, type Page } from "@playwright/test";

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

async function removeAndCheckFocus(remove: Locator, heading: Locator, isMobile: boolean) {
  if (isMobile) await remove.tap();
  else await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
}

test("course removal focuses the Courses heading and Tab reaches the remaining course", async ({ page, isMobile }) => {
  await addCourse(page, "CS 3000");
  await addCourse(page, "CS 3200");
  const heading = page.getByRole("heading", { name: "Courses", exact: true });
  const remove = (code: string) => page.getByRole("button", { name: `Remove ${code} from schedule` });
  await removeAndCheckFocus(remove("CS 3000"), heading, isMobile);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "CS 3200" })).toBeFocused();
  await removeAndCheckFocus(remove("CS 3200"), heading, isMobile);
  await expect(page.getByText("Add a course to start a week.")).toBeVisible();
});

test("professor chip removal focuses its own heading before the next chip or field", async ({ page, isMobile }) => {
  for (const label of ["Prefer these professors", "Avoid these professors"]) {
    const field = page.getByRole("textbox", { name: label });
    for (const name of ["Example A", "Example B"]) {
      await field.fill(name);
      await field.press("Enter");
    }
    const heading = page.getByRole("heading", { name: label });
    const remove = (name: string) => page.getByRole("button", { name: `Remove ${name} from ${label}` });
    await removeAndCheckFocus(remove("Example A"), heading, isMobile);
    await page.keyboard.press("Tab");
    await expect(remove("Example B")).toBeFocused();
    await removeAndCheckFocus(remove("Example B"), heading, isMobile);
    await page.keyboard.press("Tab");
    await expect(field).toBeFocused();
  }
});

test("apply an alternative generated week and keep the pinned section after reload", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await algorithms.selectOption("31308");
  await expect(databases).toHaveValue("");

  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText(/^Option 1 of /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate schedules" })).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: /schedules fit/ })).toBeVisible();
  const preview = page.getByText(/CS 3000 31308 · CS 3200 \d{5}/);
  const first = await preview.innerText();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^Option 2 of /)).toBeVisible();
  await expect(preview).not.toHaveText(first);
  const crn = (await preview.innerText()).match(/CS 3200 (\d{5})/)![1];
  await expect(databases).toHaveValue("");

  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(databases).toHaveValue(crn);
  await expect(page.getByRole("status").filter({ hasText: "Applied option 2" })).toBeVisible();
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
    expect(await page.getByRole("main").evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(1);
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

test("course selection and blocked time edits retain keyboard focus and expose toggle states", async ({ page }) => {
  const search = page.getByLabel("Add a course");
  await search.fill("CS 3000");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^CS 3000 ·/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();

  const section = page.getByRole("combobox", { name: "Section for CS 3000" });
  await section.focus();
  await section.selectOption("31308");
  await expect(section).toBeFocused();
  await expect(page.getByRole("checkbox", { name: "Required for CS 3000, CRN 31308" })).toBeChecked();
  await page.getByRole("button", { name: "Remove CS 3000, CRN 31308 from schedule" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Courses", exact: true })).toBeFocused();

  const add = page.getByRole("button", { name: "Add blocked time" });
  await add.press("Enter");
  await expect(page.getByRole("textbox", { name: "Blocked time name 1" })).toBeFocused();
  const days = page.getByRole("group", { name: "Blocked days" });
  await expect(days).toHaveAccessibleDescription("Choose at least one day.");
  const day = days.getByRole("button", { name: "Tue" });
  await day.press("Space");
  await expect(day).toHaveAttribute("aria-pressed", "true");
  const start = page.getByLabel("Starts", { exact: true });
  const end = page.getByLabel("Ends", { exact: true });
  await days.getByRole("button", { name: "Sat" }).press("Tab");
  await expect(start).toBeFocused();
  // Chromium also tabs into the native picker inside the time input.
  for (let step = 0; step < 6 && await start.evaluate((field) => field === document.activeElement); step++) {
    await expect(start).toHaveCSS("outline-style", "solid", { timeout: 1000 });
    await page.keyboard.press("Tab");
  }
  await expect(end).toBeFocused();
  await end.fill("15:00");
  await expect(end).toHaveAttribute("aria-invalid", "true");
  await expect(end).toHaveAccessibleDescription("It has to end after it starts.");
  await page.getByRole("button", { name: "Delete blocked time 1" }).press("Enter");
  await expect(add).toBeFocused();
  const off = page.getByRole("button", { name: "Fri off" });
  await off.press("Space");
  await expect(off).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("combobox", { name: "How strict for days off" })).toBeVisible();
});
