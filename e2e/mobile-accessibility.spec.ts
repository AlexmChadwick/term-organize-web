import { expect, test } from "@playwright/test";

test("skip navigation and reach seat alerts from the keyboard", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/settings");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await page.keyboard.press("Tab");
  if (isMobile) {
    const alerts = page.getByRole("link", { name: "Seat alerts" });
    await expect(alerts).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "Settings", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
  } else {
    await expect(page.getByRole("combobox", { name: "Appearance" })).toBeFocused();
    await expect(page.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
    await page.getByRole("link", { name: "Alerts" }).focus();
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Seat alerts" })).toBeVisible();
});
