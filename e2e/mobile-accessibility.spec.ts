import { expect, test, type Page } from "@playwright/test";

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
