/** SPDX-License-Identifier: AGPL-3.0-only */

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import manifest from "../package.json";

test("privacy, license and web source are accessible from the footer", async ({ page }) => {
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await expect(footer).toContainText("Term Organize is unofficial. Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.");
  await expect(footer.getByRole("link", { name: "Source code" })).toHaveAttribute("href", "https://github.com/AlexmChadwick/term-organize-web");
  await footer.getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  const main = page.getByRole("main");
  await expect(main).toContainText("No student personal data leaves the browser");
  await expect(main).toContainText("equivalence pairs");
  await expect(main).toContainText("push subscription");
  await footer.getByRole("link", { name: "About and license" }).click();
  await expect(main).toContainText(`Web version ${manifest.version}`);
  await main.getByRole("link", { name: "GNU Affero General Public License v3.0" }).click();
  await expect(main.locator("pre")).toContainText("GNU AFFERO GENERAL PUBLIC LICENSE");
});

for (const path of ["/", "/privacy", "/legal", "/settings"]) {
  test(`accessibility smoke on ${path}`, async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(path);
    await expect(page.getByRole("contentinfo")).toContainText("courses in this snapshot");
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") {
        await page.getByRole("button", { name: "Switch to dark mode" }).click();
        await expect(page.locator("html")).toHaveClass(/dark/);
      }
      const overflow = await page.locator("html, .app-shell, .topbar, main, footer").evaluateAll((elements) =>
        elements.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.tagName)
      );
      expect(overflow, theme).toEqual([]);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]), theme).toEqual([]);
    }
  });
}
