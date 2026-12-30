import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // Use sections in the bundled Spring 2027 catalog and synthetic plan rows.
  await page.addInitScript(() => {
    const storage = "term-organize.user.v1";
    if (localStorage.getItem(storage)) return;
    const key = { subject: "CS", number: "3000" };
    const course = { key, title: "Algorithms and Data", label: "CS 3000", credits: 4 };
    localStorage.setItem(storage, JSON.stringify({
      version: 1,
      preferences: { selectedTermCode: "202730" },
      plans: [{
        id: "week", name: "Week", termCode: "202730", isPrimary: true, manualPinsMigrated: true,
        courses: [
          { key, colorIndex: 0, isRequired: true, pinnedCRN: " 31308 ", excludedCRNs: [] },
          { key, colorIndex: 1, isRequired: true, pinnedCRN: "33214", excludedCRNs: ["33214"] },
        ],
        filters: { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 },
        selectedCRNs: [" 31308 ", "33214"], favoriteCombinations: [["31308"], ["31308", "33214"]], createdAt: 1, updatedAt: 1,
      }],
      degreePlans: [{
        id: "degree", name: "Degree", isPrimary: true,
        completed: [{ id: "prereq", key: { subject: "CS", number: "2700" }, label: "CS 2700", title: "CS 2700", credits: 4 }],
        terms: [
          { id: "spring", season: "spring", year: 2027, courses: [
            { ...course, id: "other", crn: "31897" },
            { ...course, id: "matched", crn: "33214" },
          ] },
          { id: "fall", season: "fall", year: 2027, courses: [] },
        ],
        createdAt: 1, updatedAt: 1,
      }],
    }));
  });
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/banner/offerings", (route) => route.fulfill({
    json: { checkedTerms: ["202710"], offered: { "CS 3000": ["202710"] } },
  }));

  await page.goto("/schedule");
});

test("preview moves, relax just the rejected pin and apply the generated week", async ({ page }) => {
  const generate = page.getByRole("button", { name: "Generate schedules" });
  await generate.click();
  await expect(page.getByText("Works without CS 3000 (CRN 33214)")).toBeVisible();
  const unmatched = page.getByRole("button", { name: "Apply to degree plan only, option 1" });
  const matched = page.getByRole("button", { name: "Apply to degree plan, option 2" });
  await expect(unmatched).toHaveAccessibleDescription(/Move CS 3000 \(CRN 31897\) to Fall 2027.*no matching pin.*keeps CRN 31308 and CRN 33214.*stays unchanged/);
  await expect(matched).toHaveAccessibleDescription(/Move CS 3000 \(CRN 33214\) to Fall 2027.*CS 3000 \(CRN 33214\) comes out of this schedule/);

  const required = (crn: string) => page.getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: `CS 3000 · CRN ${crn}` }) })
    .getByRole("checkbox", { name: "Required" });
  await page.getByRole("button", { name: "Make optional" }).click();
  await expect(required("31308")).toBeChecked();
  await expect(required("33214")).not.toBeChecked();
  await generate.click();
  await expect(page.getByText("CS 3000 31308", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(page.getByText("Pinned for future searches. Omitted from this week.")).toBeVisible();
  await page.reload();
  await expect(required("33214")).not.toBeChecked();
  await expect(page.locator('a[href="/section/202730/31308"]').first()).toBeVisible();
  await expect(page.locator('a[href="/section/202730/33214"]')).toHaveCount(0);
});

test("batched moves confirm only the move saved to the degree plan", async ({ page }) => {
  await page.getByRole("button", { name: "Generate schedules" }).click();
  const first = page.getByRole("button", { name: "Apply to degree plan only, option 1" });
  const second = page.getByRole("button", { name: "Apply to degree plan, option 2" });
  await expect(second).toBeVisible();
  // The first move changes only the degree plan, invalidating the second preview.
  await first.or(second).evaluateAll(([degreeOnly, matched]) => {
    (degreeOnly as HTMLButtonElement).click();
    (matched as HTMLButtonElement).click();
  });
  await expect(page.getByText(/Moved CS 3000/)).toHaveText("Moved CS 3000 (CRN 31897) to Fall 2027");
  await expect(page.getByRole("link", { name: "CS 3000 · CRN 33214" })).toBeVisible();
  const data = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
  expect(data.degreePlans[0].terms[1].courses).toMatchObject([{ crn: "31897" }]);
});

for (const matched of [false, true]) {
  test(`apply a ${matched ? "matching" : "degree-only"} move and reload both plans`, async ({ page }) => {
    await page.getByRole("button", { name: "Generate schedules" }).click();
    const action = matched ? "Apply to degree plan, option 2" : "Apply to degree plan only, option 1";
    const move = page.getByRole("button", { name: action, exact: true });
    if (matched) await expect(move).toHaveAccessibleDescription(/Removes 1 favorite combination/);
    await move.click();
    const moved = matched ? "33214" : "31897";
    await expect(page.getByText(`Moved CS 3000 (CRN ${moved}) to Fall 2027`)).toBeVisible();

    const checkPlans = async () => {
      await expect(page.getByRole("link", { name: "CS 3000 · CRN 31308" })).toBeVisible();
      await expect(page.getByRole("link", { name: "CS 3000 · CRN 33214" })).toHaveCount(matched ? 0 : 1);
      const data = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
      expect(data.degreePlans[0].terms).toMatchObject([
        { id: "spring", courses: [{ crn: matched ? "31897" : "33214" }] },
        { id: "fall", courses: [{ crn: moved }] },
      ]);
      expect(data.plans[0].selectedCRNs).toEqual(matched ? ["31308"] : ["31308", "33214"]);
      expect(data.plans[0].favoriteCombinations).toEqual(matched ? [["31308"]] : [["31308"], ["31308", "33214"]]);
    };
    await checkPlans();
    await page.reload();
    await checkPlans();
  });
}
