import { expect, test, type Page } from "@playwright/test";
import { emptyUserData, type UserData, type WatchItem } from "../src/lib/user";

const storageKey = "term-organize.user.v1";

function watch(crn: string): WatchItem {
  return {
    termCode: "202730", courseKey: { subject: "TEST", number: "1000" }, crn,
    courseTitle: "Example", sectionLabel: "Lecture", addedAt: 1, lastSeatsRemaining: 0,
    lastWaitlistRemaining: 0, seatCapacity: 20, notifyOnWaitlist: false,
  };
}

function stored(page: Page): Promise<UserData> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), storageKey);
}

async function selectBackup(page: Page) {
  const data = emptyUserData();
  data.watchlist = [watch("23456")];
  data.preferences.selectedTermCode = "202730";
  data.preferences.notificationsEnabled = true;
  data.preferences.watchlistIntervalMinutes = 1;
  data.preferences.showWeekends = true;
  await page.locator('input[type="file"]').setInputFiles({
    name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
  });
  await expect(page.getByRole("dialog", { name: "Which watchlist should you keep?" })).toBeVisible();
}

test("only chosen watches reach an existing push subscription", async ({ page }) => {
  const current = emptyUserData();
  current.watchlist = [watch("12345")];
  current.preferences.autoRefreshSeats = false;
  await page.addInitScript(({ key, data }) => {
    localStorage.setItem(key, JSON.stringify(data));
    Object.defineProperty(PushManager.prototype, "getSubscription", {
      value: async () => ({ toJSON: () => ({ endpoint: "https://example.invalid/alerts" }) }),
    });
  }, { key: storageKey, data: current });

  const uploads: string[][] = [];
  await page.route("**/api/push/subscribe", (route) => {
    const { watchlist } = route.request().postDataJSON();
    uploads.push(watchlist.map((item: WatchItem) => item.crn));
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings");
  await expect.poll(() => uploads.flat()).toContain("12345");
  const before = await stored(page);

  await selectBackup(page);
  await page.getByRole("button", { name: "Cancel import" }).click();
  expect(await stored(page)).toEqual(before);

  await selectBackup(page);
  await page.getByRole("button", { name: "Keep current watchlist" }).click();
  await expect(page.getByLabel("Show Saturday")).toBeChecked();
  expect((await stored(page)).watchlist).toEqual(before.watchlist);

  await selectBackup(page);
  expect(uploads.flat()).not.toContain("23456");
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect.poll(() => uploads.at(-1)).toEqual(["23456"]);
  expect((await stored(page)).preferences).toEqual({ ...before.preferences, showWeekends: true });
});

test("backup settings cannot turn automatic checks or push back on", async ({ page }) => {
  const current = emptyUserData();
  current.preferences.autoRefreshSeats = false;
  current.preferences.backgroundRefreshEnabled = false;
  await page.addInitScript(({ key, data }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
  }, { key: storageKey, data: current });
  await page.goto("/settings");
  await expect(page.getByLabel("Refresh the watchlist")).not.toBeChecked();
  await selectBackup(page);
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect(page.getByLabel("Show Saturday")).toBeChecked();
  await page.reload();
  await expect(page.getByLabel("Show Saturday")).toBeChecked();
  expect(await stored(page)).toMatchObject({
    watchlist: [watch("23456")],
    preferences: { autoRefreshSeats: false, backgroundRefreshEnabled: false, notificationsEnabled: false },
  });
});

test("an oversized backup is rejected before reading or replacing data", async ({ page }) => {
  await page.goto("/settings");
  await page.getByLabel("Show Saturday").check();
  const notice = page.getByRole("status");
  await expect(notice).toBeEmpty();
  const before = await stored(page);
  const input = page.locator('input[type="file"]');
  const read = await input.evaluate((element: HTMLInputElement) => {
    const file = new File([new Uint8Array(16 * 1024 * 1024 + 1)], "large.json");
    const transfer = new DataTransfer();
    transfer.items.add(file);
    element.files = transfer.files;
    let read = false;
    file.text = async () => { read = true; return "{}"; };
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return read;
  });
  await expect(notice).toHaveText(/16 MiB or less/);
  await expect(notice).toBeVisible();
  expect(read).toBe(false);
  expect(await stored(page)).toEqual(before);
});
