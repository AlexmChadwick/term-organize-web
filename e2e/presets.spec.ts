import { test, expect } from "@playwright/test";
test("select, combine and persist schedule presets", async ({ page }) => {
  await page.goto("/schedule");
  const presets = page.getByRole("group", { name: "Schedule presets" });
  const preset = (name: string) => presets.getByRole("button", { name });
  await preset("Morning person").click();
  await expect(preset("Morning person")).toHaveAttribute("aria-pressed", "true");
  await preset("Night owl").click();
  await expect(preset("Morning person")).toHaveAttribute("aria-pressed", "false");
  await preset("Compact days").click();
  await preset("Long weekends").click();
  await preset("Compact days").click();
  await expect(preset("Long weekends")).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(preset("Night owl")).toHaveAttribute("aria-pressed", "true");
  await expect(preset("Long weekends")).toHaveAttribute("aria-pressed", "true");
  await expect(preset("Compact days")).toHaveAttribute("aria-pressed", "false");
});
