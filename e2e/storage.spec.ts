/** SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { emptyUserData } from "../src/lib/user";

const storageKey = "term-organize.user.v1";
const termCode = "202730";

function stored(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), storageKey);
}

function backupFile(json: string) {
  return { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(json) };
}

async function denyWrites(page: Page) {
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("Full", "QuotaExceededError");
      write.call(this, name, value);
    };
  }, storageKey);
}

test.beforeEach(async ({ context }) => {
  await context.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
  await context.route("**/api/catalog/202730", (route) => route.fulfill({ json: {
    version: 1, term: { code: termCode, bannerDescription: "Spring 2027 Semester" },
    generatedAt: 1, sectionsUpdatedAt: 1, subjects: [], campuses: [], attributes: [], courses: [], sections: [],
  } }));
});

test.describe("Settings backups", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/settings");
    await expect.poll(() => stored(page)).toBeTruthy();
    await expect(page.getByRole("status")).toBeAttached();
  });

  test("fractional calendar hours still allow later edits, reload and export", async ({ page }) => {
    await page.getByLabel("Calendar starts").fill("8.5");
    await page.getByLabel("Calendar ends").fill("20.2");
    await page.getByLabel("Show Saturday").check();
    const expected = { calendarStartHour: 9, calendarEndHour: 20, showWeekends: true };
    await expect.poll(async () => JSON.parse((await stored(page))!).preferences).toMatchObject(expected);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export JSON" }).click();
    await expect(page.getByRole("status")).toHaveText(/Started downloading/);
    const file = await download;
    const json = await readFile(await file.path(), "utf8");
    expect(JSON.parse(json).preferences).toMatchObject(expected);
    await page.reload();
    await expect(page.getByLabel("Calendar starts")).toHaveValue("9");
    await expect(page.getByLabel("Calendar ends")).toHaveValue("20");
    await expect(page.getByLabel("Show Saturday")).toBeChecked();
  });

  test("open the file picker from the keyboard and announce import and erase results", async ({ page }) => {
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Export JSON" }).focus();
    await page.keyboard.press("Tab");
    const button = page.getByRole("button", { name: "Import JSON" });
    await expect(button).toBeFocused();
    await expect(button).toHaveCSS("outline-style", "solid");
    await button.press("Enter");
    page.once("dialog", (dialog) => dialog.accept());
    const data = emptyUserData();
    data.preferences.showWeekends = true;
    await (await picker).setFiles(backupFile(JSON.stringify(data)));
    await expect(page.getByRole("status")).toHaveText("Imported your data.");
    await expect(page.getByLabel("Show Saturday")).toBeChecked();
    await page.getByRole("button", { name: "Erase local data" }).click();
    await page.getByRole("button", { name: "Erase", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("Cleared local data.");
    await expect(page.getByLabel("Show Saturday")).not.toBeChecked();
  });

  const plan = { id: "duplicate", name: "Schedule", termCode, courses: [] };
  const degree = { id: "duplicate", name: "Degree" };
  for (const [scenario, json, message, confirmations] of [
    ["invalid JSON", "{", /Invalid or unsupported/, 0],
    ["duplicate schedules", JSON.stringify({ ...emptyUserData(), plans: [plan, plan] }), /Invalid or unsupported/, 0],
    ["duplicate degrees", JSON.stringify({ ...emptyUserData(), degreePlans: [degree, degree] }), /Invalid or unsupported/, 0],
    ["cancellation", JSON.stringify(emptyUserData()), /Import canceled/, 1],
    ["failed replacement", JSON.stringify(emptyUserData()), /Could not save/, 1],
  ] as const) {
    test(`import preserves settings and stored bytes on ${scenario}`, async ({ page }) => {
      await page.getByLabel("Show Saturday").check();
      await expect.poll(async () => JSON.parse((await stored(page))!).preferences.showWeekends).toBe(true);
      const original = await stored(page);
      if (scenario === "failed replacement") await denyWrites(page);
      let prompts = 0;
      page.on("dialog", async (dialog) => {
        prompts++;
        if (scenario === "failed replacement") await dialog.accept();
        else await dialog.dismiss();
      });
      await page.locator('input[type="file"]').setInputFiles(backupFile(json));
      await expect(page.getByRole("status")).toHaveText(message);
      expect(prompts).toBe(confirmations);
      await expect(page.getByLabel("Show Saturday")).toBeChecked();
      expect(await stored(page)).toBe(original);
    });
  }
});
