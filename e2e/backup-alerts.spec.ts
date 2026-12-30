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

function backupFile(data: unknown) {
  return { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) };
}

function backupData() {
  const data = emptyUserData();
  const item = watch("23456");
  const extra = { ...item, studentID: "SYNTHETIC", courseKey: { ...item.courseKey, studentID: "NESTED", file: "local.txt" } };
  data.watchlist = [extra];
  data.preferences.selectedTermCode = "202730";
  data.preferences.notificationsEnabled = true;
  data.preferences.watchlistIntervalMinutes = 1;
  data.preferences.showWeekends = true;
  return data;
}

async function selectBackup(page: Page, data = backupData()) {
  await page.getByLabel("Import JSON").setInputFiles(backupFile(data));
  await expect(page.getByRole("dialog", { name: "Which watchlist should you keep?" })).toBeVisible();
}

const subscription = { endpoint: "https://example.invalid/alerts", keys: { p256dh: "test", auth: "fixture" } };

function expectedUpload(crns: string[]) {
  return {
    subscription, intervalMinutes: 15,
    watchlist: crns.map((crn) => ({
      termCode: "202730", crn, courseKey: { subject: "TEST", number: "1000" },
      lastSeatsRemaining: 0, lastWaitlistRemaining: 0, notifyOnWaitlist: false,
    })),
  };
}

async function openWithPush(page: Page, current: UserData) {
  current.preferences.autoRefreshSeats = false;
  await page.addInitScript(({ key, data, subscription }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
    Object.defineProperty(PushManager.prototype, "getSubscription", {
      value: async () => ({ toJSON: () => subscription }),
    });
  }, { key: storageKey, data: current, subscription });

  const uploads: unknown[] = [];
  await page.route("**/api/push/subscribe", (route) => {
    uploads.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings");
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(current.watchlist.slice(0, 40).map((watch) => watch.crn)));
  return uploads;
}

test("only chosen watch IDs and seat state reach an existing push subscription", async ({ page }) => {
  const current = emptyUserData();
  current.watchlist = [watch("12345")];
  const uploads = await openWithPush(page, current);
  const before = await stored(page);

  await selectBackup(page);
  await page.getByRole("button", { name: "Cancel import" }).click();
  expect(await stored(page)).toEqual(before);

  await selectBackup(page);
  await page.getByRole("button", { name: "Keep current watchlist" }).click();
  await expect(page.getByLabel("Show Saturday")).toBeChecked();
  expect((await stored(page)).watchlist).toEqual(before.watchlist);

  await selectBackup(page);
  for (const body of uploads) expect(body).toEqual(expectedUpload(["12345"]));
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(["23456"]));
  expect(JSON.stringify(uploads)).not.toContain("studentID");
  expect((await stored(page)).watchlist).toEqual([watch("23456")]);
  expect((await stored(page)).preferences).toEqual({ ...before.preferences, showWeekends: true });
});

test("import keeps 41 watches locally and warns which section misses push coverage", async ({ page }) => {
  const uploads = await openWithPush(page, emptyUserData());
  const data = backupData();
  const crns = Array.from({ length: 41 }, (_, i) => String(10000 + i));
  data.watchlist = crns.map(watch);
  await selectBackup(page, data);
  await expect(page.getByRole("dialog")).toContainText(/first 40 sections on the backup watchlist.*CRN 10040/);
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect(page.getByRole("status")).toContainText(/first 40 sections on your watchlist.*CRN 10040/);
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(crns.slice(0, 40)));
  expect(JSON.stringify(uploads)).not.toContain("10040");
  expect((await stored(page)).watchlist).toEqual(data.watchlist);

  await selectBackup(page);
  await expect(page.getByRole("dialog")).toContainText(/first 40 sections on the current watchlist.*CRN 10040/);
  await page.getByRole("button", { name: "Keep current watchlist" }).click();
  await expect(page.getByRole("status")).toContainText(/first 40 sections on your watchlist.*CRN 10040/);
  await page.goto("/watchlist");
  await expect(page.getByRole("status")).toContainText("first 40 of your 41");
  await expect(page.getByRole("listitem").filter({ hasText: "Outside the closed-browser alert limit" })).toHaveCount(1);
  await expect(page.getByRole("listitem").filter({ hasText: "CRN 10040" })).toContainText("Outside the closed-browser alert limit");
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
