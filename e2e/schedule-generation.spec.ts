import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const storage = "term-organize.user.v1";
    if (localStorage.getItem(storage)) return;
    const algorithms = { key: { subject: "CS", number: "3000" }, colorIndex: 0, isRequired: true, excludedCRNs: [] };
    const databases = { ...algorithms, key: { subject: "CS", number: "3200" }, colorIndex: 1, pinnedCRN: "37966" };
    // Spring 2027 has a single section of CS 6966, worth 2 to 4 credits.
    const practicum = { ...algorithms, key: { subject: "CS", number: "6966" }, creditLow: 2, creditHigh: 4 };
    const filters = { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 };
    const base = {
      termCode: "202730", isPrimary: false, manualPinsMigrated: true, filters,
      favoriteCombinations: [], createdAt: 1, updatedAt: 1,
    };
    const conflict = {
      ...base, courses: [{ ...databases, colorIndex: 0, pinnedCRN: "32621" }, databases], selectedCRNs: ["32621", "37966"],
    };
    localStorage.setItem(storage, JSON.stringify({
      version: 1,
      preferences: { selectedTermCode: "202730" },
      plans: [
        { ...base, id: "a", name: "Week A", isPrimary: true, courses: [{ ...algorithms, pinnedCRN: "31308" }], selectedCRNs: ["31308"] },
        { ...base, id: "b", name: "Week B", courses: [databases], selectedCRNs: ["37966"] },
        { ...conflict, id: "conflict", name: "Conflict" },
        { ...conflict, id: "twin", name: "Twin" },
        {
          ...base, id: "topics", name: "Repeated", filters: { ...filters, courseCount: 1 }, selectedCRNs: [],
          courses: [{ ...algorithms, isRequired: false }, { ...algorithms, colorIndex: 1 }],
        },
        {
          ...base, id: "credits", name: "Practicums", selectedCRNs: ["31308"],
          courses: [
            { ...algorithms, pinnedCRN: "31308" },
            { ...practicum, colorIndex: 1, credits: 2 },
            { ...practicum, colorIndex: 2, credits: 4 },
          ],
        },
      ],
    }));
  });
});

test("switching plans discards completed weeks and blockers even for identical rows", async ({ page }) => {
  await page.goto("/schedule");
  const generate = page.getByRole("button", { name: "Generate schedules" });
  const use = page.getByRole("button", { name: "Use this week" });
  await generate.click();
  await expect(use).toBeVisible();
  await page.getByRole("button", { name: "Week B", exact: true }).click();
  await expect(use).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Section" })).toHaveValue("37966");
  await page.getByRole("button", { name: "Week A", exact: true }).click();
  await expect(use).toHaveCount(0);

  await page.getByRole("button", { name: "Conflict", exact: true }).click();
  await generate.click();
  const options = page.getByRole("button", { name: /Make optional/ });
  await expect(options).toHaveCount(2);
  for (const [crn, other] of [["32621", "37966"], ["37966", "32621"]]) {
    const button = page.getByRole("button", { name: `Make optional, CS 3200 (CRN ${crn})`, exact: true });
    await expect(button).toHaveAccessibleDescription(`1 schedule · CS 3200 (CRN ${crn}) overlaps CS 3200 (CRN ${other})`);
  }
  await page.getByRole("button", { name: "Twin", exact: true }).click();
  await expect(options).toHaveCount(0);
  await expect(page.getByText(/always overlap/)).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Required", exact: true, checked: true })).toHaveCount(2);
});

test("a delayed worker result cannot replace another plan's week", async ({ page }) => {
  await page.addInitScript(() => {
    // Hold the first real worker response until the second plan has finished.
    let held = false;
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (event) => {
          if (held || !event.data?.result?.schedules) return;
          held = true;
          event.stopImmediatePropagation();
          document.documentElement.dataset.held = "true";
          window.addEventListener("release-week", () => {
            this.dispatchEvent(new MessageEvent("message", { data: event.data }));
          }, { once: true });
        });
      }
    };
  });
  await page.goto("/schedule");
  const generate = page.getByRole("button", { name: "Generate schedules" });
  await generate.click();
  await expect(page.locator("html")).toHaveAttribute("data-held", "true");
  await page.getByRole("button", { name: "Week B", exact: true }).click();
  await expect(generate).toBeEnabled();
  await generate.click();
  const week = page.getByText("CS 3200 37966", { exact: true });
  await expect(week).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("release-week")));
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(week).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Section" })).toHaveValue("37966");
  await expect(page.locator('a[href="/section/202730/37966"]').first()).toBeVisible();
});

test("changing search inputs, term or creating a plan clears the previous result", async ({ page }) => {
  await page.goto("/schedule");
  for (const name of ["Prefer these professors", "Avoid these professors"]) {
    await expect(page.getByRole("textbox", { name })).toHaveAttribute("placeholder", "Last, First (press Enter)");
  }
  const generate = page.getByRole("button", { name: "Generate schedules" });
  const use = page.getByRole("button", { name: "Use this week" });
  for (const edit of [
    () => page.getByRole("combobox", { name: "Sort" }).selectOption("fewestDays"),
    () => page.getByRole("button", { name: "Night owl" }).click(),
    () => page.getByRole("combobox", { name: "Section" }).selectOption("33214"),
    () => page.getByLabel("Hide full sections").check(),
  ]) {
    await generate.click();
    await expect(use).toBeVisible();
    await edit();
    await expect(use).toHaveCount(0);
  }
  await page.getByLabel("Hide full sections").uncheck();
  await generate.click();
  await expect(use).toBeVisible();
  await page.locator("#term-select").selectOption("202710");
  await expect(page.locator("main").getByText("Fall 2026", { exact: true })).toBeVisible();
  await expect(use).toHaveCount(0);
  await page.locator("#term-select").selectOption("202730");
  await generate.click();
  await expect(use).toBeVisible();
  await page.getByRole("button", { name: "New plan" }).click();
  await expect(use).toHaveCount(0);
});

test("a repeated course keeps its section on the required row through the worker and reload", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Repeated", exact: true }).click();
  await page.getByRole("button", { name: "Generate schedules" }).click();
  const preview = await page.getByText(/^CS 3000 \d{5}$/).innerText();
  const crn = preview.split(" ")[2]!;
  await page.getByRole("button", { name: "Use this week" }).click();
  const sections = page.getByRole("combobox", { name: "Section" });
  await expect(sections.nth(0)).toHaveValue("");
  await expect(sections.nth(1)).toHaveValue(crn);
  await page.reload();
  await expect(sections.nth(0)).toHaveValue("");
  await expect(sections.nth(1)).toHaveValue(crn);
});

test("a batched plan edit keeps valid suggestions without confirming a skipped optional change", async ({ page }) => {
  await page.goto("/schedule");
  const plan = page.getByRole("button", { name: "Conflict", exact: true });
  await plan.click();
  await page.getByRole("button", { name: "Generate schedules" }).click();
  const action = page.getByRole("button", { name: "Make optional, CS 3200 (CRN 32621)" });
  await expect(action).toBeVisible();
  // Re-selecting the same plan replaces its object without changing the generation key.
  await plan.or(action).evaluateAll(([current, optional]) => {
    (current as HTMLButtonElement).click();
    (optional as HTMLButtonElement).click();
  });
  await expect(page.getByRole("checkbox", { name: "Required", exact: true, checked: true })).toHaveCount(2);
  await expect(page.getByText(/Updated required courses/)).toHaveCount(0);
  await expect(action).toBeVisible();
  await action.click();
  await expect(page.getByText(/Updated required courses/)).toBeVisible();
  await expect(action).toHaveCount(0);
});

for (const chosen of [2, 3]) {
  test(`make only practicum row ${chosen} optional by its accessible name`, async ({ page }) => {
    await page.goto("/schedule");
    await page.getByRole("button", { name: "Practicums", exact: true }).click();
    await page.getByRole("button", { name: "Generate schedules" }).click();
    const label = (row: number) => `CS 6966 (row ${row})`;
    const action = (row: number) => page.getByRole("button", { name: `Make optional, ${label(row)}`, exact: true });
    for (const row of [2, 3]) {
      await expect(page.getByText(`Works without ${label(row)}`, { exact: true })).toBeVisible();
      await expect(action(row)).toHaveAccessibleDescription("1 schedule · these CS 6966 rows need different sections");
    }
    await action(chosen).click();
    const checkRows = async () => {
      for (const row of [2, 3]) {
        const entry = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: label(row), exact: true }) });
        await expect(entry.getByRole("spinbutton")).toHaveValue(row === 2 ? "2" : "4");
        await expect(entry.getByRole("checkbox", { name: "Required" })).toBeChecked({ checked: row !== chosen });
      }
    };
    await checkRows();
    await page.reload();
    await checkRows();
  });
}
