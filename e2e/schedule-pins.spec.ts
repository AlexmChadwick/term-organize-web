import { expect, test } from "@playwright/test";

test("preview moves, relax just the rejected pin and apply the generated week", async ({ page }) => {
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
        selectedCRNs: [" 31308 ", "33214"], favoriteCombinations: [], createdAt: 1, updatedAt: 1,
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
