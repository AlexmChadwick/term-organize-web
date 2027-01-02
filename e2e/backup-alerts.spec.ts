import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { emptyPlanFilters, emptyUserData, type UserData, type WatchItem } from "../src/lib/user";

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

async function openWithPush(page: Page, current: UserData, path = "/settings") {
  current.preferences.autoRefreshSeats = false;
  await page.addInitScript(({ key, data, subscription }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
    // Start with an enrolled browser, independent of when the dev server installs sw.js.
    const browserSubscription = {
      endpoint: subscription.endpoint,
      toJSON: () => subscription,
      unsubscribe: async () => {
        sessionStorage.setItem("unsubscribed", "yes");
        return true;
      },
    };
    const pushManager = {
      getSubscription: async () => sessionStorage.getItem("unsubscribed") ? null : browserSubscription,
      subscribe: async () => {
        sessionStorage.removeItem("unsubscribed");
        return browserSubscription;
      },
    };
    const showNotification = async (title: string) => sessionStorage.setItem("seatAlert", title);
    Object.defineProperty(window, "Notification", { value: { permission: "granted" } });
    const registration = { pushManager, showNotification };
    Object.defineProperty(navigator.serviceWorker, "ready", { value: Promise.resolve(registration) });
    Object.defineProperty(navigator.serviceWorker, "getRegistration", { value: async () => registration });
  }, { key: storageKey, data: current, subscription });

  const uploads: unknown[] = [];
  await page.route("**/api/push/subscribe", (route) => {
    expect(route.request().method()).toBe("POST");
    uploads.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(path);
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

  const incoming = backupData();
  const display = {
    sectionLabel: "Student Name - TEST ONLY",
    courseTitle: "(000) 000-0000",
    addedAt: 101, lastCheckedAt: 102, lastNotifiedAt: 103,
  };
  Object.assign(incoming.watchlist[0], display);
  const other = {
    ...watch("34567"),
    sectionLabel: "/Users/ExampleStudent/Documents/audit.pdf",
    courseTitle: "From C:\\Users\\ExampleStudent\\Downloads\\title.txt",
  };
  incoming.watchlist.push(other);
  const paths = [
    "/run/media/ExampleStudent/USB/plan.pdf",
    "/c/Users/ExampleStudent/plan.pdf",
    "/cygdrive/c/Users/ExampleStudent/x.pdf",
  ];
  paths.forEach((courseTitle, i) => incoming.watchlist.push({ ...watch(String(23457 + i)), courseTitle }));
  await selectBackup(page, incoming);
  for (const body of uploads) expect(body).toEqual(expectedUpload(["12345"]));
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(incoming.watchlist.map((item) => item.crn)));
  expect(JSON.stringify(uploads)).not.toMatch(/studentID|ExampleStudent|courseTitle|sectionLabel/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON" }).click();
  const json = await readFile(await (await download).path(), "utf8");
  expect(json).not.toMatch(/ExampleStudent|audit\.pdf|title\.txt/i);
  const cleaned = [
    { ...watch("23456"), ...display },
    { ...watch("34567"), sectionLabel: "", courseTitle: "" },
    ...incoming.watchlist.slice(2).map(({ crn }) => ({ ...watch(crn), courseTitle: "" })),
  ];
  expect(JSON.parse(json).watchlist).toEqual(cleaned);
  expect((await stored(page)).watchlist).toEqual(cleaned);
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
  await expect(page.getByRole("status", { name: "Closed-browser alert coverage" })).toContainText("first 40 of your 41");
  await expect(page.getByRole("listitem").filter({ hasText: "Outside the closed-browser alert limit" })).toHaveCount(1);
  const row = (crn: string) => page.getByRole("listitem").filter({ hasText: `CRN ${crn}` });
  await expect(row("10040")).toContainText("Outside the closed-browser alert limit");
  await expect(row("10039")).toContainText("Within the closed-browser alert limit");
  await row("10000").getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(crns.slice(1)));
  await expect(row("10000")).toHaveCount(0);
  await expect(row("10040")).toContainText("Within the closed-browser alert limit");
  await expect(page.getByText(/Outside the closed-browser alert limit/)).toHaveCount(0);
  expect((await stored(page)).watchlist).toEqual(data.watchlist.slice(1));
});

function withPlans(name: string) {
  const data = emptyUserData();
  const key = { subject: "TEST", number: "1000" };
  const plan = { id: name, name, isPrimary: true, createdAt: 1, updatedAt: 2 };
  data.plans = [{
    ...plan, termCode: "202730", filters: emptyPlanFilters(), favoriteCombinations: [],
    courses: [{ key, colorIndex: 0, excludedCRNs: [], isRequired: true }], selectedCRNs: ["12345"],
  }];
  data.degreePlans = [{
    ...plan, terms: [], substitutions: [], courseEquivalences: [],
    completed: [{ id: "row", key, label: "TEST 1000", title: "Example", credits: 4 }],
  }];
  return data;
}

for (const hasWatches of [false, true]) {
  test(`invalid backups preserve schedules and degree plans ${hasWatches ? "with" : "without"} watches`, async ({ page }) => {
    const current = withPlans("Original");
    if (hasWatches) current.watchlist = [watch("12345")];
    const uploads = await openWithPush(page, current);
    const before = await stored(page);
    expect(before.plans).toEqual(current.plans);
    expect(before.degreePlans).toEqual(current.degreePlans);
    const count = uploads.length;
    const input = page.getByLabel("Import JSON");
    const malformed = { ...backupFile({}), buffer: Buffer.from('{"plans":[') };
    const badWatch = { ...watch("23456"), courseKey: { subject: "TEST", number: "file.txt" } };
    for (const file of [
      backupFile({}), backupFile({ unrelated: true }), backupFile([]), malformed, backupFile({ ...emptyUserData(), plans: {} }),
      backupFile({ ...emptyUserData(), degreePlans: [{ ...current.degreePlans[0], terms: [null] }] }),
      backupFile({ ...emptyUserData(), watchlist: [badWatch] }),
    ]) {
      await input.setInputFiles(file);
      await expect(page.getByRole("status")).toHaveText(/not a valid Term Organize backup.*unchanged/);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Keep current watchlist" })).toHaveCount(0);
      expect(await stored(page)).toEqual(before);
    }
    expect(uploads).toHaveLength(count);
    await page.reload();
    // App startup syncs the existing subscription again, independently of file selection.
    await expect.poll(() => uploads.length).toBeGreaterThan(count);
    expect(await stored(page)).toEqual(before);
    for (const body of uploads) expect(body).toEqual(expectedUpload(hasWatches ? ["12345"] : []));
  });
}

test("a complete empty backup replaces populated plans and survives a reload", async ({ page }) => {
  const current = withPlans("Original");
  await openWithPush(page, current);
  expect((await stored(page)).plans).toHaveLength(1);
  expect((await stored(page)).degreePlans).toHaveLength(1);
  await page.getByLabel("Import JSON").setInputFiles(backupFile(emptyUserData()));
  await expect(page.getByRole("status")).toHaveText("Imported your data.");
  await expect.poll(() => stored(page)).toMatchObject({ plans: [], degreePlans: [] });
  await page.reload();
  await expect(page.getByRole("button", { name: "Export JSON" })).toBeEnabled();
  expect(await stored(page)).toMatchObject({ plans: [], degreePlans: [] });
});

test("Keep current watchlist replaces plans only after a valid backup and a choice", async ({ page }) => {
  const current = withPlans("Original");
  current.watchlist = [watch("12345")];
  const uploads = await openWithPush(page, current);
  const before = await stored(page);
  const incoming = withPlans("New");
  incoming.watchlist = [watch("23456")];
  await selectBackup(page, incoming);
  expect(await stored(page)).toEqual(before);
  await page.getByRole("button", { name: "Keep current watchlist" }).click();
  await expect(page.getByRole("status")).toHaveText("Imported your data.");
  await page.reload();
  await expect(page.getByLabel("Refresh the watchlist")).not.toBeChecked();
  expect(await stored(page)).toMatchObject({
    plans: incoming.plans, degreePlans: incoming.degreePlans, watchlist: current.watchlist,
  });
  for (const body of uploads) expect(body).toEqual(expectedUpload(["12345"]));
});

test("Tab reaches Import JSON and keyboard dismissal returns focus to the picker", async ({ page }) => {
  // Enable picker interception before navigation and keep it active across keyboard opens.
  let opened = 0;
  page.on("filechooser", async (picker) => {
    await picker.setFiles(opened === 0 ? [] : backupFile(backupData()));
    opened++;
  });
  await page.goto("/settings");
  await page.getByLabel("Show Saturday").check();
  const before = await stored(page);
  const input = page.getByLabel("Import JSON");
  const dialog = page.getByRole("dialog", { name: "Which watchlist should you keep?" });
  const status = page.getByRole("status");
  await page.getByRole("button", { name: "Export JSON" }).focus();
  await page.keyboard.press("Tab");
  await expect(input).toBeFocused();
  await expect(page.locator("label").filter({ has: input })).toHaveCSS("outline-style", "solid");

  await page.keyboard.press("Enter");
  await expect.poll(() => opened).toBe(1);
  await expect(input).toBeFocused();
  await expect(dialog).toHaveCount(0);
  expect(await stored(page)).toEqual(before);

  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(status).toContainText("Import canceled.");
  expect(await stored(page)).toEqual(before);

  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Cancel import" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await expect(status).toContainText("Import canceled.");
  expect(await stored(page)).toEqual(before);

  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Keep current watchlist" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toHaveText("Imported your data.");
  await expect(input).toBeFocused();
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

function liveSection(item: WatchItem, seatsRemaining: number) {
  return {
    ...item.courseKey, crn: item.crn, seatsRemaining, waitlistRemaining: 0, waitlistCount: 0,
    seatCapacity: 20, title: "Example", classType: "Lecture", sectionNumber: "01",
  };
}

for (const trigger of ["Check now", "timer"]) {
  test(`${trigger} finds an opening on distinct course 41 and leaves missing sections unchecked`, async ({ page }) => {
    const data = emptyUserData();
    data.preferences.selectedTermCode = "202730";
    data.preferences.watchlistIntervalMinutes = 1;
    data.watchlist = Array.from({ length: 41 }, (_, i) => ({
      ...watch(String(10000 + i)), courseKey: { subject: "TEST", number: String(1000 + i) },
    }));
    const keys = data.watchlist.map((item) => item.courseKey);
    data.watchlist.push({ ...watch("20000"), lastCheckedAt: 123 });
    await page.clock.install();
    await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: storageKey, data });
    const requests: unknown[] = [];
    await page.route("**/api/banner/watch", (route) => {
      const request = route.request().postDataJSON();
      requests.push(request);
      const sections = request.courses.slice(0, 40).map(({ number }: { number: string }) =>
        liveSection(data.watchlist[Number(number) - 1000], number === "1040" ? 3 : 0));
      return route.fulfill({ json: { sections } });
    });
    await page.goto("/watchlist");
    await expect(page.getByText(/CRN 20000/)).toBeVisible();
    if (trigger === "timer") await page.clock.fastForward(61_000);
    else {
      await page.getByRole("button", { name: "Check now" }).click();
      await expect(page.getByText(/1 seat alert.*could not be checked/)).toBeVisible();
    }
    await expect.poll(async () => (await stored(page)).watchlist[40].lastSeatsRemaining).toBe(3);
    expect(requests).toEqual([
      { term: "202730", courses: keys.slice(0, 40) }, { term: "202730", courses: keys.slice(40) },
    ]);
    const { watchlist } = await stored(page);
    expect(watchlist[40].lastNotifiedAt).toBeGreaterThan(0);
    expect(watchlist.slice(0, 41).every((item) => item.lastCheckedAt)).toBe(true);
    expect(watchlist[41]).toEqual(data.watchlist[41]);
  });
}

for (const action of ["erase", "replace", "remove"]) {
  test(`a pending seat check cannot undo ${action} or sync the old watch again`, async ({ page }) => {
    const data = emptyUserData();
    data.preferences.notificationsEnabled = true;
    data.preferences.selectedTermCode = "202730";
    data.watchlist = [watch("12345")];
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await page.route("**/api/banner/watch", async (route) => {
      started.resolve();
      await pending.promise;
      await route.fulfill({ json: { sections: [liveSection(data.watchlist[0], 3)] } });
    });
    const uploads = await openWithPush(page, data, "/watchlist");
    await page.getByRole("button", { name: "Check now" }).click();
    await started.promise;
    if (action === "remove") {
      await page.getByRole("button", { name: "Remove" }).click();
    } else {
      await page.getByRole("navigation").getByRole("link", { name: /^(Settings|More)$/ }).click();
      if (action === "erase") {
        await page.getByRole("button", { name: "Erase local data" }).click();
        await page.getByRole("button", { name: "Erase", exact: true }).click();
      } else {
        await selectBackup(page);
        await page.getByRole("button", { name: "Use backup watchlist" }).click();
      }
    }
    const expected = action === "replace" ? ["23456"] : [];
    const crns = async () => (await stored(page)).watchlist.map((item) => item.crn);
    await expect.poll(crns).toEqual(expected);
    await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(expected));
    const count = uploads.length;
    const finished = page.waitForEvent("requestfinished", (req) => req.url().endsWith("/api/banner/watch"));
    pending.resolve();
    await finished;
    // Wait for the response handler and React's save and push effects before checking the next startup.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await crns()).toEqual(expected);
    expect(await page.evaluate(() => sessionStorage.getItem("seatAlert"))).toBeNull();
    await page.reload();
    await expect.poll(() => uploads.length).toBeGreaterThan(count);
    expect(await crns()).toEqual(expected);
    for (const body of uploads.slice(count)) expect(body).toEqual(expectedUpload(expected));
  });
}

test("closed-browser alerts stay checked until the server confirms removal on retry", async ({ page }) => {
  const current = emptyUserData();
  current.watchlist = [watch("12345")];
  const requests: unknown[] = [];
  const pending = Promise.withResolvers<void>();
  const retryPending = Promise.withResolvers<void>();
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true } }));
  await page.route("**/api/push/unsubscribe", async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await pending.promise;
      return route.fulfill({ status: 503, json: { ok: false } });
    }
    if (requests.length === 2) {
      await retryPending.promise;
      return route.fulfill({ status: 503, json: { ok: false } });
    }
    return route.fulfill({ json: { ok: true } });
  });
  const uploads = await openWithPush(page, current, "/watchlist");
  const toggle = page.getByRole("checkbox", { name: "Also alert when this browser is closed" });
  const off = page.getByText("Closed-browser alerts are off.");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toBeChecked();
  await expect(off).toHaveCount(0);
  await expect.poll(() => requests).toEqual([{ endpoint: subscription.endpoint }]);
  expect(await page.evaluate(() => sessionStorage.getItem("unsubscribed"))).toBeNull();
  pending.resolve();
  const error = page.getByRole("alert").filter({ hasText: "server did not confirm removal" });
  await expect(error).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(off).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("unsubscribed"))).toBeNull();
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(false);
  const count = uploads.length;
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(async () => (await stored(page)).watchlist).toEqual([]);
  const retry = page.getByRole("button", { name: "Retry removal" });
  await retry.click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(retry).toBeDisabled();
  await expect(error).toHaveCount(0, { timeout: 3000 });
  retryPending.resolve();
  await expect(error).toBeVisible();
  await expect(error).toContainText("Alerts may still arrive.");
  await expect(toggle).toBeChecked();
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(off).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(error).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("unsubscribed"))).toBe("yes");
  expect(requests).toEqual(Array(3).fill({ endpoint: subscription.endpoint }));
  expect(uploads).toHaveLength(count);
});

async function failNextAlertSave(page: Page, enabled: boolean) {
  await page.evaluate(({ key, enabled }) => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key && JSON.parse(value).preferences.backgroundRefreshEnabled === enabled) {
        Storage.prototype.setItem = write;
        throw new DOMException("Storage full", "QuotaExceededError");
      }
      write.call(this, name, value);
    };
  }, { key: storageKey, enabled });
}

test("a failed save of the sync pause allows removal to be retried", async ({ page }) => {
  const data = emptyUserData();
  data.watchlist = [watch("12345")];
  let requests = 0;
  await page.route("**/api/push/unsubscribe", (route) => {
    requests++;
    return route.fulfill({ json: { ok: true } });
  });
  await openWithPush(page, data, "/watchlist");
  await failNextAlertSave(page, false);
  const toggle = page.getByLabel("Also alert when this browser is closed");
  await expect(toggle).toBeChecked();
  await toggle.click();
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("Could not pause watchlist sync", { timeout: 5000 });
  await expect(toggle).toBeEnabled();
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(true);
  await expect(error).not.toContainText("sync is paused");
  await expect(toggle).toBeChecked();
  expect(requests).toBe(0);
  await page.getByRole("button", { name: "Retry removal" }).click();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  expect(requests).toBe(1);
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(false);
});

test("enrollment syncs the remaining watches after a removal during the subscribe request", async ({ page }) => {
  const data = emptyUserData();
  data.watchlist = [watch("12345"), watch("23456")];
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQID" } }));
  await page.route("**/api/push/unsubscribe", (route) => route.fulfill({ json: { ok: true } }));
  const uploads = await openWithPush(page, data, "/watchlist");
  const toggle = page.getByLabel("Also alert when this browser is closed");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();

  const pending = Promise.withResolvers<void>();
  await page.route("**/api/push/subscribe", async (route) => {
    await pending.promise;
    await route.fallback();
  }, { times: 1 });
  const enrolling = page.waitForRequest("**/api/push/subscribe");
  await toggle.click();
  expect((await enrolling).postDataJSON()).toEqual(expectedUpload(["12345", "23456"]));
  await page.getByRole("listitem").filter({ hasText: "CRN 12345" }).getByRole("button", { name: "Remove" }).click();
  expect((await stored(page)).watchlist).toEqual([watch("23456")]);
  pending.resolve();

  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked({ timeout: 5000 });
  expect((await stored(page)).preferences).toMatchObject({ backgroundRefreshEnabled: true, notificationsEnabled: true });
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(["23456"]));
  await expect(page.getByRole("button", { name: /^Retry (enabling|removal)$/ })).toHaveCount(0);
});

test("a failed save after enrollment offers a retry and keeps removal available", async ({ page }) => {
  const data = emptyUserData();
  data.watchlist = [watch("12345")];
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQID" } }));
  await page.route("**/api/push/unsubscribe", (route) => route.fulfill({ json: { ok: true } }));
  const uploads = await openWithPush(page, data, "/watchlist");
  const toggle = page.getByLabel("Also alert when this browser is closed");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  await failNextAlertSave(page, true);
  const count = uploads.length;
  await toggle.click();
  await expect.poll(() => uploads.length).toBeGreaterThan(count);
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("Could not save alert settings", { timeout: 5000 });
  await expect(error).toContainText("Alerts may still arrive");
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  expect(uploads.at(-1)).toEqual(expectedUpload(["12345"]));
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(false);
  const failedCount = uploads.length;
  await page.getByRole("button", { name: "Retry enabling" }).click();
  await expect(page.getByText("Closed-browser alerts are on.")).toBeVisible();
  await expect(error).toHaveCount(0);
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  expect(uploads.length).toBeGreaterThan(failedCount);
  expect(uploads.at(-1)).toEqual(expectedUpload(["12345"]));
  expect((await stored(page)).preferences).toMatchObject({ backgroundRefreshEnabled: true, notificationsEnabled: true });
});

test("a plan rename in another tab neither uploads watches nor cancels a pending seat check", async ({ page, context }) => {
  const data = withPlans("Original");
  data.preferences.selectedTermCode = "202730";
  data.watchlist = [watch("12345")];
  const uploads = await openWithPush(page, data, "/watchlist");
  const editor = await context.newPage();
  const editorUploads = await openWithPush(editor, data, "/schedule");
  const name = editor.getByLabel("Plan name");
  await expect(name).toHaveValue("Original");
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/banner/watch", async (route) => {
    await pending.promise;
    await route.fulfill({ json: { sections: [liveSection(data.watchlist[0], 3)] } });
  });
  const checking = page.waitForRequest("**/api/banner/watch");
  await page.getByRole("button", { name: "Check now" }).click();
  await checking;
  const before = [uploads.length, editorUploads.length];
  await page.evaluate((key) => {
    window.addEventListener("storage", (event) => {
      if (event.key === key && event.newValue && JSON.parse(event.newValue).plans[0].name === "Renamed") {
        sessionStorage.setItem("renameSeen", "yes");
      }
    });
  }, storageKey);
  await name.fill("Renamed");
  await name.blur();
  await page.waitForFunction(() => sessionStorage.getItem("renameSeen") === "yes");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect.soft([uploads.length, editorUploads.length]).toEqual(before);
  pending.resolve();
  await expect(page.getByRole("status", { name: "Seat check" })).toHaveText("1 seat alert.", { timeout: 5000 });
  const saved = await stored(page);
  expect(saved.plans[0].name).toBe("Renamed");
  expect(saved.watchlist[0].lastSeatsRemaining).toBe(3);
});

test("removal waits for a subscription upload in another tab", async ({ page, context }) => {
  const data = emptyUserData();
  data.watchlist = [watch("12345")];
  await openWithPush(page, data, "/watchlist");
  const other = await context.newPage();
  await openWithPush(other, data, "/watchlist");
  const order: string[] = [];
  const pending = Promise.withResolvers<void>();
  await other.route("**/api/push/subscribe", async (route) => {
    await pending.promise;
    order.push("subscribe");
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/push/unsubscribe", (route) => {
    order.push("unsubscribe");
    return route.fulfill({ json: { ok: true } });
  });
  const uploading = other.waitForRequest("**/api/push/subscribe");
  await other.reload();
  await uploading;
  const toggle = page.getByLabel("Also alert when this browser is closed");
  await expect(toggle).toBeChecked();
  await toggle.click();
  // Release the upload once removal either queues for the lock or reaches the server.
  await expect.poll(async () => order.length > 0 || page.evaluate(async () =>
    !!(await navigator.locks.query()).pending?.length)).toBe(true);
  pending.resolve();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  await expect(toggle).not.toBeChecked();
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(false);
  await expect.poll(() => order.length).toBe(2);
  expect(order).toEqual(["subscribe", "unsubscribe"]);
});

async function openTwoAlertTabs(page: Page, context: BrowserContext) {
  const data = emptyUserData();
  data.watchlist = [watch("12345")];
  const removals: unknown[] = [];
  await context.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQID" } }));
  await context.route("**/api/push/unsubscribe", (route) => {
    removals.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await openWithPush(page, data, "/watchlist");
  const other = await context.newPage();
  await openWithPush(other, data, "/watchlist");
  const label = "Also alert when this browser is closed";
  const toggle = page.getByLabel(label);
  const otherToggle = other.getByLabel(label);
  await expect(toggle).toBeChecked();
  await expect(otherToggle).toBeChecked();
  await toggle.click();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  await expect(other.getByRole("main").getByRole("alert")).toContainText("Watchlist sync is paused.");
  // The test subscription is stored per tab. A real browser shares it across tabs.
  const setOtherSubscribed = (on: boolean) => other.evaluate((on) => {
    if (on) sessionStorage.removeItem("unsubscribed");
    else sessionStorage.setItem("unsubscribed", "yes");
  }, on);
  return { other, toggle, otherToggle, removals, setOtherSubscribed };
}

test("Retry removal finishes when another tab already removed the subscription", async ({ page, context }) => {
  const { other, otherToggle, removals, setOtherSubscribed } = await openTwoAlertTabs(page, context);
  const error = other.getByRole("main").getByRole("alert");
  const retry = other.getByRole("button", { name: "Retry removal" });
  await other.evaluate(async () => {
    const { pushManager } = await navigator.serviceWorker.ready;
    const read = pushManager.getSubscription;
    pushManager.getSubscription = async () => {
      pushManager.getSubscription = read;
      throw new DOMException("Lookup failed", "AbortError");
    };
  });
  await retry.click();
  await expect(error).toContainText("Could not read the browser subscription to confirm removal.", { timeout: 5000 });
  await expect(otherToggle).toBeChecked();

  await setOtherSubscribed(false);
  await retry.click();
  await expect(other.getByText("Closed-browser alerts are off.")).toBeVisible({ timeout: 5000 });
  await expect(otherToggle).not.toBeChecked();
  await expect(error).toHaveCount(0);
  expect(removals).toEqual([{ endpoint: subscription.endpoint }]);
});

test("a second alerts tab rereads the subscription on focus and when alerts turn on elsewhere", async ({ page, context }) => {
  const { other, toggle, otherToggle, setOtherSubscribed } = await openTwoAlertTabs(page, context);
  await setOtherSubscribed(false);
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(otherToggle).not.toBeChecked({ timeout: 5000 });
  await expect(other.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Retry removal" })).toHaveCount(0);

  await setOtherSubscribed(true);
  await toggle.click();
  await expect(page.getByText("Closed-browser alerts are on.")).toBeVisible();
  await expect(otherToggle).toBeChecked({ timeout: 5000 });
  await expect(other.getByRole("main").getByRole("alert")).toHaveCount(0);
});

for (const action of ["enabling", "removal"] as const) {
  test(`an error from a failed ${action} clears when another tab turns alerts on`, async ({ page, context }) => {
    const { other, toggle, otherToggle, setOtherSubscribed } = await openTwoAlertTabs(page, context);
    const focus = () => other.evaluate(() => window.dispatchEvent(new Event("focus")));
    const error = other.getByRole("main").getByRole("alert");
    const retry = other.getByRole("button", { name: `Retry ${action}` });
    const path = action === "enabling" ? "**/api/push/subscribe" : "**/api/push/unsubscribe";
    const message = action === "enabling" ? "Could not save the push subscription." : "The server did not confirm removal.";
    await other.route(path, (route) => route.fulfill({ status: 503, json: { ok: false } }));
    if (action === "enabling") {
      await setOtherSubscribed(false);
      await focus();
      await expect(otherToggle).not.toBeChecked({ timeout: 5000 });
      await otherToggle.click();
    } else {
      await retry.click();
    }
    await expect(error).toContainText(message, { timeout: 5000 });

    // Focus alone finds the same subscription and must keep the error from this tab.
    await focus();
    await expect(otherToggle).toBeChecked({ timeout: 5000 });
    await other.waitForTimeout(200);
    await expect(error).toContainText(message);
    await expect(retry).toBeVisible();

    await toggle.click();
    await expect(page.getByText("Closed-browser alerts are on.")).toBeVisible();
    await expect(error).toHaveCount(0, { timeout: 5000 });
    await expect(retry).toHaveCount(0);
    await expect(otherToggle).toBeChecked();
  });
}

test("an enabling error before any subscription exists clears when another tab enables alerts under default preferences", async ({ page, context }) => {
  const data = emptyUserData();
  data.watchlist = [watch("12345")];
  await context.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQID" } }));
  await openWithPush(page, data, "/watchlist");
  const other = await context.newPage();
  await openWithPush(other, data, "/watchlist");
  const label = "Also alert when this browser is closed";
  const toggle = page.getByLabel(label);
  const otherToggle = other.getByLabel(label);
  // The test subscription is stored per tab. A real browser shares it across tabs.
  const setSubscribed = (tab: Page, on: boolean) => tab.evaluate((on) => {
    if (on) sessionStorage.removeItem("unsubscribed");
    else sessionStorage.setItem("unsubscribed", "yes");
    window.dispatchEvent(new Event("focus"));
  }, on);
  // Both tabs start with the default preference (on) and no browser subscription.
  await setSubscribed(page, false);
  await setSubscribed(other, false);
  await expect(toggle).not.toBeChecked({ timeout: 5000 });
  await expect(otherToggle).not.toBeChecked({ timeout: 5000 });
  expect((await stored(other)).preferences.backgroundRefreshEnabled).toBe(true);

  const error = other.getByRole("main").getByRole("alert");
  const retry = other.getByRole("button", { name: "Retry enabling" });
  await other.route("**/api/push/vapid", (route) => route.abort());
  await otherToggle.click();
  await expect(error).toContainText("Could not enable closed-browser alerts.", { timeout: 5000 });
  await expect(retry).toBeVisible();
  await other.unroute("**/api/push/vapid");

  await toggle.click();
  await expect(page.getByText("Closed-browser alerts are on.")).toBeVisible();
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(true);
  await setSubscribed(other, true);
  await expect(otherToggle).toBeChecked({ timeout: 5000 });
  await expect(error).toHaveCount(0, { timeout: 5000 });
  await expect(retry).toHaveCount(0);
});

test("a failed enable reports at once when no service worker is active and clears once one subscribes", async ({ page }) => {
  await page.addInitScript((subscription) => {
    const ready = Promise.withResolvers<unknown>();
    const browserSubscription = { endpoint: subscription.endpoint, toJSON: () => subscription };
    Object.assign(window, {
      activateWorker: () => ready.resolve({ pushManager: { getSubscription: async () => browserSubscription } }),
    });
    Object.defineProperty(navigator.serviceWorker, "ready", { value: ready.promise });
    Object.defineProperty(navigator.serviceWorker, "getRegistration", { value: async () => undefined });
  }, subscription);
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQID" } }));
  await page.route("**/api/push/subscribe", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto("/watchlist");
  const toggle = page.getByLabel("Also alert when this browser is closed");
  await expect(toggle).toBeEnabled();
  await page.route("**/api/push/vapid", (route) => route.abort());
  await toggle.click();
  const error = page.getByRole("main").getByRole("alert");
  const retry = page.getByRole("button", { name: "Retry enabling" });
  await expect(error).toContainText("Could not enable closed-browser alerts.", { timeout: 5000 });
  await expect(retry).toBeEnabled({ timeout: 5000 });
  await expect(toggle).toBeEnabled();
  await expect(page.getByText("Asking this browser for push")).toHaveCount(0);

  // Another tab registers the worker and subscribes.
  await page.evaluate(() => {
    (window as unknown as { activateWorker: () => void }).activateWorker();
    window.dispatchEvent(new Event("focus"));
  });
  await expect(toggle).toBeChecked({ timeout: 5000 });
  await expect(error).toHaveCount(0, { timeout: 5000 });
  await expect(retry).toHaveCount(0);
});

test("an enabling error stays when the follow-up subscription lookup fails", async ({ page }) => {
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQID" } }));
  await openWithPush(page, emptyUserData(), "/watchlist");
  const toggle = page.getByLabel("Also alert when this browser is closed");
  await page.evaluate(() => {
    sessionStorage.setItem("unsubscribed", "yes");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(toggle).not.toBeChecked({ timeout: 5000 });
  await page.evaluate(async () => {
    const { pushManager } = await navigator.serviceWorker.ready;
    const read = pushManager.getSubscription;
    pushManager.getSubscription = async () => {
      pushManager.getSubscription = read;
      sessionStorage.setItem("lookupFailed", "yes");
      throw new DOMException("Lookup failed", "AbortError");
    };
  });
  await page.route("**/api/push/vapid", (route) => route.abort());
  await toggle.click();
  const error = page.getByRole("main").getByRole("alert");
  await expect(error).toContainText("Could not enable closed-browser alerts.", { timeout: 5000 });
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("lookupFailed"))).toBe("yes");

  await page.evaluate(() => {
    sessionStorage.removeItem("unsubscribed");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(toggle).toBeChecked({ timeout: 5000 });
  await page.waitForTimeout(200);
  await expect(error).toContainText("Could not enable closed-browser alerts.");
  await expect(page.getByRole("button", { name: "Retry enabling" })).toBeVisible();
});

test("erasing plans after a failed unsubscribe keeps sync paused through import and reload", async ({ page }) => {
  const current = emptyUserData();
  current.watchlist = [watch("12345")];
  let attempts = 0;
  await page.route("**/api/push/unsubscribe", (route) => {
    expect(route.request().postDataJSON()).toEqual({ endpoint: subscription.endpoint });
    const ok = ++attempts === 2;
    return route.fulfill({ status: ok ? 200 : 503, json: { ok } });
  });
  const uploads = await openWithPush(page, current, "/watchlist");
  await expect(page.getByLabel("Also alert when this browser is closed")).toBeChecked();
  await page.getByLabel("Also alert when this browser is closed").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("server did not confirm removal");
  const count = uploads.length;
  await page.goto("/settings");
  await page.getByRole("button", { name: "Erase local data" }).click();
  await page.getByRole("button", { name: "Erase", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Cleared local data.");
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(false);
  await selectBackup(page);
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect(page.getByRole("status")).toContainText("Imported your data.");
  await page.goto("/watchlist");
  await page.reload();
  await expect(page.getByText(/CRN 23456/)).toBeVisible();
  expect((await stored(page)).preferences.backgroundRefreshEnabled).toBe(false);
  await page.getByRole("button", { name: "Retry removal" }).click();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  expect(attempts).toBe(2);
  expect(uploads).toHaveLength(count);
});

test("a completed check respects a notification opt-out during the request", async ({ page }) => {
  const data = emptyUserData();
  data.preferences.notificationsEnabled = true;
  data.watchlist = [watch("12345")];
  await openWithPush(page, data, "/watchlist");
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route("**/api/banner/watch", async (route) => {
    started.resolve();
    await pending.promise;
    await route.fulfill({ json: { sections: [liveSection(data.watchlist[0], 3)] } });
  });
  await page.getByRole("button", { name: "Check now" }).click();
  await started.promise;
  const status = page.getByRole("status", { name: "Seat check" });
  await expect(status).toHaveText("Checking Banner…");
  await page.getByLabel("Browser notifications").uncheck();
  pending.resolve();
  await expect(status).toHaveText("1 seat alert.");
  expect(await page.evaluate(() => sessionStorage.getItem("seatAlert"))).toBeNull();
  expect((await stored(page)).preferences.notificationsEnabled).toBe(false);
});

test("an older seat response cannot roll back a newer check", async ({ page }) => {
  const data = emptyUserData();
  data.watchlist = [watch("12345")];
  await openWithPush(page, data, "/watchlist");
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  await page.route("**/api/banner/watch", async (route) => {
    const seats = ++calls === 1 ? 0 : 3;
    if (!seats) {
      started.resolve();
      await pending.promise;
    }
    await route.fulfill({ json: { sections: [liveSection(data.watchlist[0], seats)] } });
  });
  const check = page.getByRole("button", { name: "Check now" });
  await check.click();
  await started.promise;
  await check.click();
  await expect(page.getByText("1 seat alert.", { exact: true })).toBeVisible();
  const finished = page.waitForEvent("requestfinished", (req) => req.url().endsWith("/api/banner/watch"));
  pending.resolve();
  await finished;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect((await stored(page)).watchlist[0].lastSeatsRemaining).toBe(3);
});

test("a failed batch leaves its old timestamps but later courses are still checked", async ({ page }) => {
  const data = emptyUserData();
  data.preferences.selectedTermCode = "202730";
  data.watchlist = Array.from({ length: 41 }, (_, i) => ({
    ...watch(String(10000 + i)), courseKey: { subject: "TEST", number: String(1000 + i) }, lastCheckedAt: 123,
  }));
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: storageKey, data });
  await page.route("**/api/banner/watch", (route) => route.request().postDataJSON().courses.length > 1
    ? route.fulfill({ status: 502, json: { error: "Offline" } })
    : route.fulfill({ json: { sections: [liveSection(data.watchlist[40], 3)] } }));
  await page.goto("/watchlist");
  await expect(page.getByText(/CRN 10040/)).toBeVisible();
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByText(/1 seat alert.*could not be checked/)).toBeVisible();
  const { watchlist } = await stored(page);
  expect(watchlist.slice(0, 40)).toEqual(data.watchlist.slice(0, 40));
  expect(watchlist[40].lastSeatsRemaining).toBe(3);
});

test("turning off the timer discards an automatic check in progress", async ({ page }) => {
  const data = emptyUserData();
  data.preferences.watchlistIntervalMinutes = 1;
  data.watchlist = [watch("12345")];
  await page.clock.install();
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: storageKey, data });
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route("**/api/banner/watch", async (route) => {
    started.resolve();
    await pending.promise;
    await route.fulfill({ json: { sections: [liveSection(data.watchlist[0], 3)] } });
  });
  await page.goto("/settings");
  await expect(page.getByLabel("Minutes between seat checks")).toHaveValue("1");
  await page.clock.fastForward(61_000);
  await started.promise;
  await page.getByLabel("Refresh the watchlist").uncheck();
  const finished = page.waitForEvent("requestfinished", (req) => req.url().endsWith("/api/banner/watch"));
  pending.resolve();
  await finished;
  await page.clock.runFor(100);
  expect((await stored(page)).watchlist).toEqual(data.watchlist);
});

async function deferBackup(page: Page, data: UserData) {
  return page.getByLabel("Import JSON").evaluateHandle((element: HTMLInputElement, data) => {
    const read = Promise.withResolvers<string>();
    const file = new File([], "deferred.json");
    file.text = () => read.promise;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    element.files = transfer.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return async () => {
      read.resolve(JSON.stringify(data));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    };
  }, data);
}

test("a delayed backup keeps the browser alert choices made during the read", async ({ page }) => {
  const uploads = await openWithPush(page, withPlans("Original"));
  const automatic = page.getByLabel("Refresh the watchlist");
  await automatic.check();
  const finish = await deferBackup(page, withPlans("Later"));
  await automatic.uncheck();
  await page.getByLabel("Minutes between seat checks").fill("7");
  await finish.evaluate((resolve) => resolve());
  await expect(page.getByRole("status")).toHaveText("Imported your data.");
  await page.reload();
  await expect(automatic).not.toBeChecked();
  expect((await stored(page)).preferences.watchlistIntervalMinutes).toBe(7);
  expect((await stored(page)).plans[0].name).toBe("Later");
  expect(uploads.at(-1)).toEqual({ ...expectedUpload([]), intervalMinutes: 7 });
});

test("a delayed first selection cannot dismiss the new watch choice or replace its plans", async ({ page }) => {
  const uploads = await openWithPush(page, withPlans("Original"));
  const finish = await deferBackup(page, withPlans("Discarded"));
  const chosen = withPlans("Chosen");
  chosen.watchlist = [watch("23456")];
  await selectBackup(page, chosen);
  await finish.evaluate((resolve) => resolve());
  expect((await stored(page)).plans[0].name).toBe("Original");
  await page.getByRole("button", { name: "Use backup watchlist" }).click();
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(["23456"]));
  await page.reload();
  expect((await stored(page)).plans[0].name).toBe("Chosen");
  expect((await stored(page)).watchlist).toEqual(chosen.watchlist);
  for (const body of uploads) expect([expectedUpload([]), expectedUpload(["23456"])]).toContainEqual(body);
});

test("leaving Settings cancels an unfinished file read", async ({ page }) => {
  const uploads = await openWithPush(page, withPlans("Original"));
  const finish = await deferBackup(page, withPlans("Discarded"));
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await expect(page.getByLabel("Import JSON")).toHaveCount(0);
  await finish.evaluate((resolve) => resolve());
  await page.reload();
  expect((await stored(page)).plans[0].name).toBe("Original");
  for (const body of uploads) expect(body).toEqual(expectedUpload([]));
});

test("a watch added in another tab during a read requires a fresh choice", async ({ page }) => {
  const uploads = await openWithPush(page, withPlans("Original"));
  const finish = await deferBackup(page, withPlans("Incoming"));
  const latest = await stored(page);
  latest.watchlist = [watch("45678")];
  await page.evaluate(({ data, key }) => {
    localStorage.setItem(key, JSON.stringify(data));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }, { key: storageKey, data: latest });
  await expect.poll(() => uploads.at(-1)).toEqual(expectedUpload(["45678"]));
  await finish.evaluate((resolve) => resolve());
  expect((await stored(page)).plans[0].name).toBe("Original");
  await page.getByRole("button", { name: "Keep current watchlist" }).click();
  await page.reload();
  expect((await stored(page)).plans[0].name).toBe("Incoming");
  expect((await stored(page)).watchlist).toEqual(latest.watchlist);
  for (const body of uploads.slice(1)) expect(body).toEqual(expectedUpload(["45678"]));
});

test("Degree keeps a free-form backup row local and requests only the real course", async ({ page }) => {
  const data = withPlans("Mixed");
  const real = { subject: "CS", number: "3000" };
  const row = data.degreePlans[0].completed[0];
  row.key = real;
  row.label = "CS 3000";
  data.degreePlans[0].completed.push({
    ...row, id: "local", label: "Local placeholder", key: { subject: "STUDENT", number: "123456789" },
  });
  const requests: unknown[] = [];
  await page.route("**/api/banner/course-info", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { courses: [] } });
  });
  await openWithPush(page, emptyUserData());
  await page.getByLabel("Import JSON").setInputFiles(backupFile(data));
  await expect(page.getByRole("status")).toHaveText("Imported your data.");
  await page.goto("/degree");
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  expect(requests).toEqual([{ keys: [real], attributes: true, suggest: true }]);
  expect((await stored(page)).degreePlans[0].completed[1]).toMatchObject({ label: "Local placeholder", key: null });
});

test("duplicate IDs cannot replace populated plans but distinct rows may repeat a course", async ({ page }) => {
  const uploads = await openWithPush(page, withPlans("Original"));
  const before = await stored(page);
  const file = page.getByLabel("Import JSON");
  const data = withPlans("Replacement");
  const plan = data.degreePlans[0];
  const row = plan.completed[0];
  const term = { id: "fall", season: "fall" as const, year: 2026, courses: [{ ...row, id: "second" }] };
  plan.terms = [term];
  const different = { ...row, id: "third", key: { subject: "CS", number: "3000" } };
  for (const degreePlans of [
    [plan, { ...plan, completed: [different] }],
    [{ ...plan, terms: [term, { ...term, year: 2027, courses: [different] }] }],
    [{ ...plan, terms: [{ ...term, courses: [row] }] }],
  ]) {
    await file.setInputFiles(backupFile({ ...data, degreePlans }));
    await expect(page.getByRole("status")).toContainText(/not a valid Term Organize backup.*unchanged/, { timeout: 3000 });
    expect(await stored(page)).toEqual(before);
  }
  await page.reload();
  await expect.poll(() => uploads.length).toBeGreaterThan(1);
  expect(await stored(page)).toEqual(before);
  await file.setInputFiles(backupFile(data));
  await expect(page.getByRole("status")).toContainText("Imported your data.");
  expect((await stored(page)).degreePlans).toEqual([plan]);
});

for (const hasWatches of [true, false]) {
  test("a quota failure leaves the current planner and alerts unchanged " + (hasWatches ? "after a watch choice" : "without watches"), async ({ page }) => {
    const current = withPlans("Original");
    const data = withPlans("Replacement");
    data.preferences.showWeekends = true;
    data.plans[0].name = "file:///home/PathFixture/plan.txt";
    if (hasWatches) {
      current.watchlist = [watch("12345")];
      data.watchlist = [watch("23456")];
    }
    const uploads = await openWithPush(page, current);
    const before = await stored(page);
    const count = uploads.length;
    await page.evaluate((key) => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key && value.includes("Replacement")) {
          throw new DOMException("Storage full", "QuotaExceededError");
        }
        write.call(this, name, value);
      };
    }, storageKey);
    if (hasWatches) {
      await selectBackup(page, data);
      await page.getByRole("button", { name: "Use backup watchlist" }).click();
    } else {
      await page.getByLabel("Import JSON").setInputFiles(backupFile(data));
    }
    await expect(page.getByRole("status")).toContainText(/could not save.*unchanged/i, { timeout: 3000 });
    await expect(page.getByRole("alert").filter({ hasText: "removed text" })).toHaveCount(0);
    await expect(page.getByLabel("Show Saturday")).not.toBeChecked();
    expect(await stored(page)).toEqual(before);
    expect(uploads).toHaveLength(count);
    await page.reload();
    await expect.poll(() => uploads.length).toBeGreaterThan(count);
    await expect(page.getByLabel("Show Saturday")).not.toBeChecked();
    expect(await stored(page)).toEqual(before);
    for (const body of uploads) expect(body).toEqual(expectedUpload(hasWatches ? ["12345"] : []));
  });
}

test("an unsuccessful erase keeps the current data and watchlist", async ({ page }) => {
  const current = withPlans("Original");
  current.watchlist = [watch("12345")];
  const uploads = await openWithPush(page, current);
  const before = await stored(page);
  const count = uploads.length;
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key && !JSON.parse(value).plans.length) {
        throw new DOMException("Storage blocked", "SecurityError");
      }
      write.call(this, name, value);
    };
  }, storageKey);
  await page.getByRole("button", { name: "Erase local data" }).click();
  await page.getByRole("button", { name: "Erase", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/could not erase.*unchanged/i, { timeout: 3000 });
  expect(await stored(page)).toEqual(before);
  expect(uploads).toHaveLength(count);
});
