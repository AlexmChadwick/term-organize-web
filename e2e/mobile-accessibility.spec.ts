import { expect, test, type Page } from "@playwright/test";
import { emptyPlanFilters } from "../src/lib/user";

test.beforeEach(async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
});

async function expectLayoutFits(page: Page) {
  // The shell clips overflow, so the document width alone can miss offscreen controls.
  const overflow = await page.locator("html, .app-shell, .topbar, main").evaluateAll((elements) =>
    elements.filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.tagName)
  );
  expect(overflow).toEqual([]);
  const home = await page.getByRole("link", { name: "Term Organize home" }).boundingBox();
  const term = await page.getByRole("combobox", { name: "Term", exact: true }).boundingBox();
  expect(home!.x + home!.width).toBeLessThanOrEqual(term!.x);
}

test("soft and ghost buttons with aria-disabled match native disabled buttons", async ({ page }) => {
  const refresh = Promise.withResolvers<void>();
  await page.route("**/api/banner/course?**", async (route) => {
    await refresh.promise;
    await route.fulfill({ json: { sections: [] } });
  });
  await page.goto("/course/202730/CS/3000");
  const refreshing = page.getByRole("button", { name: "Refreshing…" });
  await expect(refreshing).toHaveAttribute("aria-disabled", "true");
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : "");
    const styles = await refreshing.evaluate((button) => {
      function appearance(element: Element) {
        const { color, backgroundColor, border, cursor } = getComputedStyle(element);
        return { color, backgroundColor, border, cursor };
      }
      const probe = document.createElement("button");
      button.after(probe);
      probe.className = "btn";
      probe.disabled = true;
      const native = appearance(probe);
      probe.disabled = false;
      probe.className = "btn ghost";
      probe.setAttribute("aria-disabled", "true");
      const ghost = appearance(probe);
      probe.remove();
      return { native, ghost, soft: appearance(button) };
    });
    expect(styles.native.border).toContain("dashed");
    expect(styles.native.cursor).toBe("not-allowed");
    expect(styles.soft).toEqual(styles.native);
    expect(styles.ghost).toEqual(styles.native);
  }
  refresh.resolve();
  await expect(page.getByRole("button", { name: "Refresh seats" })).toBeEnabled();
});

test("skip navigation and reach seat alerts from the keyboard", async ({ page, isMobile }) => {
  await page.goto("/settings");
  await expectLayoutFits(page);
  const home = page.getByRole("link", { name: "Term Organize home", exact: true });
  if (!isMobile) await expect(home).toHaveText("Term Organize", { useInnerText: true });
  await expect(page.getByRole("contentinfo")).toContainText("Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await page.keyboard.press("Tab");
  if (isMobile) {
    const alerts = page.getByRole("link", { name: "Seat alerts" });
    await expect(alerts).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("link", { name: "More", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "More", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
  } else {
    await expect(page.getByRole("combobox", { name: "Appearance" })).toBeFocused();
    await expect(page.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
    await page.getByRole("link", { name: "Alerts" }).focus();
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Seat alerts" })).toBeVisible();
});

test("Settings import participates in Tab order and Escape restores focus after erase confirmation", async ({ page }) => {
  await page.goto("/settings");
  // Enable Chromium's file chooser interception before tabbing to the input.
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Export JSON" }).focus();
  await page.keyboard.press("Tab");
  const file = page.getByLabel("Import JSON");
  await expect(file).toBeFocused();
  await expect(page.locator("label", { has: file })).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await (await picker).setFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{") });
  await expect(page.getByRole("status").filter({ hasText: "That file is not a Term Organize export." })).toBeVisible();

  await page.keyboard.press("Tab");
  const erase = page.getByRole("button", { name: "Erase local data" });
  await expect(erase).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Erase local data?" });
  await expect(dialog).toHaveAccessibleDescription(/removes schedules/);
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(erase).toBeFocused();
});

test("seat alerts announce checks and move focus to the next section or Check now", async ({ page }) => {
  await page.addInitScript(() => {
    const watchlist = ["31308", "33214"].map((crn) => ({
      crn, termCode: "202730", courseKey: { subject: "CS", number: "3000" }, courseTitle: "Algorithms".repeat(12),
      sectionLabel: "Lecture", lastSeatsRemaining: 4, seatCapacity: 20,
    }));
    localStorage.setItem("term-organize.user.v1", JSON.stringify({ watchlist, preferences: { selectedTermCode: "202730" } }));
  });
  await page.route("**/api/banner/watch", (route) => route.fulfill({ json: { sections: [] } }));
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: false } }));
  await page.goto("/watchlist");
  const check = page.getByRole("button", { name: "Check now" });
  const status = page.getByRole("main").getByRole("status");
  await expect(status).toBeEmpty();
  await expect(page.getByRole("checkbox", { name: /browser is closed/ })).toHaveAccessibleDescription(/VAPID keys/);
  await expect(page.getByRole("link", { name: "Course page for CS 3000, CRN 31308" })).toBeVisible();
  await expectLayoutFits(page);
  await check.press("Enter");
  await expect(status).toHaveText("Checked. No new openings.");
  await page.getByRole("button", { name: /Remove CS 3000, CRN 31308/ }).press("Enter");
  await expect(status).toContainText("Removed CS 3000, CRN 31308");
  await expect(page.getByRole("link", { name: "CS 3000 · CRN 33214" })).toBeFocused();
  await page.getByRole("button", { name: /Remove CS 3000, CRN 33214/ }).press("Enter");
  await expect(check).toBeFocused();
  await expect(status).toContainText("Removed CS 3000, CRN 33214");
});

async function mockBlockedPlan(page: Page) {
  const key = { subject: "CS", number: "9998" };
  const course = { id: "blocked", key, label: "CS 9998", title: "Sample", credits: 4 };
  const terms = [
    { id: "spring", season: "spring", year: 2027, courses: [course] },
    { id: "fall", season: "fall", year: 2027, courses: [] },
  ];
  const courses = [key, { subject: "CS", number: "3000" }].map((key, colorIndex) => ({
    key, colorIndex, isRequired: true, excludedCRNs: [],
  }));
  const schedule = {
    id: "schedule", name: "Spring", termCode: "202730", isPrimary: true, courses,
    filters: emptyPlanFilters(), selectedCRNs: ["99999"], favoriteCombinations: [],
  };
  await page.addInitScript((data) => localStorage.setItem("term-organize.user.v1", JSON.stringify(data)), {
    preferences: { selectedTermCode: "202730" },
    plans: [schedule],
    degreePlans: [{ id: "degree", isPrimary: true, terms }],
  });
  await page.route("**/api/banner/course-info", (route) => route.fulfill({
    json: { courses: [{ id: "CS 9998", kind: "notFound" }] },
  }));
  await page.route("**/api/banner/offerings", (route) => route.fulfill({
    json: { checkedTerms: ["202710", "202730"], offered: { "CS 9998": ["202710"] } },
  }));
}

test("a semester move on Degree returns keyboard focus to Add semester", async ({ page }) => {
  await mockBlockedPlan(page);
  await page.goto("/degree");
  const apply = page.getByRole("button", { name: "Apply to degree plan" });
  await apply.press("Enter");
  await expect(apply).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Semester 2, Fall 2027" })).toContainText("CS 9998");
  await expect(page.getByRole("button", { name: "Add semester" })).toBeFocused();
});

test("a semester move on Schedule returns keyboard focus to Generate schedules", async ({ page }) => {
  await mockBlockedPlan(page);
  await page.goto("/schedule");
  const generate = page.getByRole("button", { name: "Generate schedules" });
  await generate.press("Enter");
  const apply = page.getByRole("button", { name: "Apply to degree plan" });
  await apply.press("Enter");
  await expect(apply).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Moved CS 9998 to Fall 2027" })).toBeVisible();
  await expect(generate).toBeFocused();
});

test("removing a stale CRN returns keyboard focus to Courses", async ({ page }) => {
  await mockBlockedPlan(page);
  await page.goto("/schedule");
  const remove = page.getByRole("button", { name: "Remove CRN 99999" });
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Courses", exact: true })).toBeFocused();
});

test("Degree labels imported files, semester controls and plan selection", async ({ page }) => {
  await page.goto("/degree");
  const create = page.getByRole("button", { name: "New plan" });
  await create.focus();
  await page.keyboard.press("Tab");
  const consent = page.getByRole("checkbox", { name: "Save student name and ID with the next imported plan" });
  await expect(consent).toBeFocused();
  await expect(consent).not.toBeChecked();
  await page.keyboard.press("Tab");
  const file = page.getByLabel("Import PDF or text");
  await expect(file).toBeFocused();
  await file.setInputFiles({ name: "invalid.pdf", mimeType: "application/pdf", buffer: Buffer.from("invalid") });
  await expect(page.getByRole("status").filter({ hasText: "Could not read that file." })).toBeVisible();

  await create.press("Enter");
  await page.getByLabel("Plan name").fill("First plan");
  await expect(page.getByRole("textbox", { name: "Course to add" })).toBeVisible();
  const add = page.getByRole("button", { name: "Add semester" });
  await add.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Season for semester 1" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "Year for semester 1" })).toBeFocused();
  await page.getByRole("button", { name: /Remove semester 1/ }).press("Enter");
  await expect(add).toBeFocused();

  await create.press("Enter");
  await page.getByLabel("Plan name").fill("Study".repeat(20));
  await expectLayoutFits(page);
  const first = page.getByRole("button", { name: "First plan" });
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await first.press("Enter");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Delete plan" }).press("Enter");
  await expect(create).toBeFocused();
});
