/** SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { emptyUserData } from "../src/lib/user";

const storageKey = "term-organize.user.v1";
const termCode = "202730";
const catalog = {
  version: 1, term: { code: termCode, bannerDescription: "Spring 2027 Semester" },
  generatedAt: 1, sectionsUpdatedAt: 1, subjects: [], campuses: [], attributes: [], courses: [], sections: [],
};

function stored(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), storageKey);
}

function backupFile(json: string) {
  return { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(json) };
}

async function downloadBackup(page: Page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON" }).click();
  await expect(page.getByRole("status")).toHaveText(/Started downloading/);
  const file = await download;
  return JSON.parse(await readFile(await file.path(), "utf8"));
}

async function denyWrites(page: Page) {
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("Full", "QuotaExceededError");
      write.call(this, name, value);
    };
    window.addEventListener("restoreWrites", () => { Storage.prototype.setItem = write; }, { once: true });
  }, storageKey);
}

test.beforeEach(async ({ context }) => {
  await context.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
  await context.route("**/api/catalog/202730", (route) => route.fulfill({ json: catalog }));
});

function catalogRecord({ code, seed }: { code: string; seed?: unknown }) {
  return new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open("term-organize", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("catalogs");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("catalogs", seed === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("catalogs");
      const request = seed === undefined ? store.get(code) : store.put(seed, code);
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(request.result);
      open.result.close();
    };
  });
}

async function seedCatalog(page: Page, seed: unknown) {
  // Open the same origin without starting the app until the bad record is in place.
  await page.route("**/seed", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/seed");
  await page.evaluate(catalogRecord, { code: termCode, seed });
}

test("Course repairs invalid cached college and department fields at the same timestamp", async ({ page }) => {
  const course = {
    subject: "TEST", number: "1000", title: "Example", description: "", minCredits: 4, maxCredits: 4,
    attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true, college: "Example College", department: "Testing",
  };
  const remote = { ...catalog, courses: [course] };
  await seedCatalog(page, { ...catalog, courses: [{ ...course, college: {}, department: {} }] });
  await page.route("**/api/catalog/202730", (route) => route.fulfill({ json: remote }));
  await page.route("**/api/banner/course?*", (route) => route.abort());
  await page.goto("/course/202730/TEST/1000");
  await expect(page.getByRole("heading", { name: course.title, exact: true })).toBeVisible();
  await expect(page.getByText(course.college, { exact: true })).toBeVisible();
  await expect(page.getByText(course.department, { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(catalogRecord, { code: termCode })).toMatchObject(remote);
});

test("Course repairs an equally fresh malformed requisite and reloads with catalog and live requests blocked", async ({ page }) => {
  const course = {
    subject: "TEST", number: "1000", title: "Example", description: "", minCredits: 4, maxCredits: 4,
    attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true,
    prereqs: { or: [{ s: "TEST", n: "0999" }, { test: "Placement" }] },
    coreqs: { and: [{ s: "TEST", n: "1001" }, { test: "Lab" }] },
  };
  const remote = { ...catalog, courses: [course] };
  await seedCatalog(page, { ...catalog, courses: [{ ...course, prereqs: { test: {} } }] });
  await page.route("**/api/catalog/202730", (route) => route.fulfill({ json: remote }));
  await page.route("**/api/banner/course?*", (route) => route.abort());
  await page.goto("/course/202730/TEST/1000");
  const summary = page.getByText("TEST 0999 or Placement", { exact: true });
  await expect(summary).toBeVisible();
  await expect.poll(() => page.evaluate(catalogRecord, { code: termCode })).toMatchObject(remote);
  await page.route("**/api/catalog/202730", (route) => route.abort());
  await page.reload();
  await expect(summary).toBeVisible();
  await expect(page.getByText("TEST 1001 and Lab", { exact: true })).toBeVisible();
});

test("Schedule replaces an equally fresh cached term with no description", async ({ page }) => {
  await seedCatalog(page, { ...catalog, term: { code: termCode } });
  await page.goto("/schedule");
  const term = page.getByRole("main").getByText("Spring 2027", { exact: true });
  await expect(term).toBeVisible();
  // Schedule can render the fetched term before the cache write commits.
  await expect.poll(() => page.evaluate(catalogRecord, { code: termCode })).toMatchObject(catalog);
  await page.route("**/api/catalog/202730", (route) => route.abort());
  await page.reload();
  await expect(term).toBeVisible();
});

test.describe("Settings backups", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/settings");
    await expect.poll(() => stored(page)).toBeTruthy();
    await expect(page.getByRole("status")).toBeAttached();
  });

  for (const [kind, path] of [["section", "/section/20273/12345"], ["course", "/course/20X730/TEST/1000"]]) {
    test(`an invalid ${kind} link preserves the selected term, saving and export`, async ({ page }) => {
      const selectedTermCode = "202710";
      await page.route("**/api/catalog/202710", (route) => route.fulfill({
        json: { ...catalog, term: { code: selectedTermCode, bannerDescription: "Fall 2026 Semester" } },
      }));
      await page.locator("#term-select").selectOption(selectedTermCode);
      await expect.poll(async () => JSON.parse((await stored(page))!).preferences.selectedTermCode).toBe(selectedTermCode);
      await page.goto(path);
      await expect(page.getByRole("main").getByRole("alert")).toContainText(`Invalid ${kind} link`);
      await expect(page.locator("#term-select")).toHaveValue(selectedTermCode);
      await page.locator('a[href="/settings"]:visible').click();
      await page.getByLabel("Show Saturday").check();
      const expected = { selectedTermCode, showWeekends: true };
      await expect.poll(async () => JSON.parse((await stored(page))!).preferences).toMatchObject(expected);
      const data = await downloadBackup(page);
      expect(data.preferences).toMatchObject(expected);
      expect(data.recents).toEqual([]);
      await page.reload();
      await expect(page.getByLabel("Show Saturday")).toBeChecked();
      await expect(page.locator("#term-select")).toHaveValue(selectedTermCode);
    });
  }

  test("fractional calendar hours still allow later edits, reload and export", async ({ page }) => {
    await page.getByLabel("Calendar starts").fill("8.5");
    await page.getByLabel("Calendar ends").fill("20.2");
    await page.getByLabel("Show Saturday").check();
    const expected = { calendarStartHour: 9, calendarEndHour: 20, showWeekends: true };
    await expect.poll(async () => JSON.parse((await stored(page))!).preferences).toMatchObject(expected);
    expect((await downloadBackup(page)).preferences).toMatchObject(expected);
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
  const badColor = { ...plan, courses: [{ key: { subject: "TEST", number: "1000" }, colorIndex: 0.5 }] };
  const degree = { id: "duplicate", name: "Degree" };
  const row = { id: "row", label: "Example", title: "Example" };
  const semester = { id: "term", year: 2027, season: "fall", courses: [row] };
  const duplicateTerms = { ...degree, terms: [semester, { ...semester, season: "spring", courses: [] }] };
  const duplicateRows = { ...degree, completed: [row], terms: [semester] };
  for (const [scenario, json, message, confirmations] of [
    ["unreadable file", JSON.stringify(emptyUserData()), /Could not read.*Try again/, 0],
    ["invalid JSON", "{", /Invalid or unsupported/, 0],
    ["fractional color index", JSON.stringify({ ...emptyUserData(), plans: [badColor] }), /Invalid or unsupported/, 0],
    ["duplicate schedules", JSON.stringify({ ...emptyUserData(), plans: [plan, plan] }), /Invalid or unsupported/, 0],
    ["duplicate degrees", JSON.stringify({ ...emptyUserData(), degreePlans: [degree, degree] }), /Invalid or unsupported/, 0],
    ["duplicate semesters", JSON.stringify({ ...emptyUserData(), degreePlans: [duplicateTerms] }), /Invalid or unsupported/, 0],
    ["duplicate rows", JSON.stringify({ ...emptyUserData(), degreePlans: [duplicateRows] }), /Invalid or unsupported/, 0],
    ["cancellation", JSON.stringify(emptyUserData()), /Import canceled/, 1],
    ["failed replacement", JSON.stringify(emptyUserData()), /Could not save/, 1],
  ] as const) {
    test(`import preserves settings and stored bytes on ${scenario}`, async ({ page }) => {
      await page.getByLabel("Show Saturday").check();
      await expect.poll(async () => JSON.parse((await stored(page))!).preferences.showWeekends).toBe(true);
      const original = await stored(page);
      if (scenario === "failed replacement") await denyWrites(page);
      if (scenario === "unreadable file") {
        await page.evaluate(() => {
          File.prototype.text = async () => {
            await new Promise(requestAnimationFrame);
            throw new DOMException("Read failed", "NotReadableError");
          };
        });
      }
      let prompts = 0;
      page.on("dialog", async (dialog) => {
        prompts++;
        if (scenario === "failed replacement") await dialog.accept();
        else await dialog.dismiss();
      });
      const button = page.getByRole("button", { name: "Import JSON" });
      const picker = page.waitForEvent("filechooser");
      await button.press("Enter");
      await (await picker).setFiles(backupFile(json));
      await expect(page.getByRole("status")).toHaveText(message);
      await expect(button).toBeFocused({ timeout: 5_000 });
      expect(prompts).toBe(confirmations);
      await expect(page.getByLabel("Show Saturday")).toBeEnabled();
      await expect(page.getByLabel("Show Saturday")).toBeChecked();
      expect(await stored(page)).toBe(original);
    });
  }
});

for (const format of ["text", "PDF"]) {
  test(`degree ${format} import skips oversized rows and keeps 99 hours through reload and JSON export`, async ({ page }) => {
    const lines = [
      "Plan Name: Transfer", "Completed Courses:", "Transfer Credit (99.0 Hours) Example",
      "Spring 2027 (100.0 Hours)", "TEST 1000 (100.0 Hours) Example", "Total (128.0 Hours)",
    ];
    let file = { name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from(lines.join("\n")) };
    if (format === "PDF") {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(lines.join("\n"), { x: 30, y: 700, size: 12 });
      file = { name: "plan.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) };
    }
    await page.goto("/degree");
    await expect.poll(() => stored(page)).toBeTruthy();
    await page.getByLabel("Import PDF or text").setInputFiles(file);
    await expect(page.getByRole("status")).toHaveText("Imported Transfer. Skipped 2 lines.");
    await page.getByLabel("Plan name").fill("Updated");
    const expected = [{
      name: "Updated", completed: [{ label: "Transfer Credit", credits: 99 }],
      terms: [{ season: "spring", year: 2027, courses: [] }],
    }];
    await expect.poll(async () => JSON.parse((await stored(page))!).degreePlans).toMatchObject(expected);
    await page.reload();
    await expect(page.getByLabel("Plan name")).toHaveValue("Updated");
    await expect(page.getByLabel("Credits for Transfer Credit")).toHaveValue("99");
    await page.locator('a[href="/settings"]:visible').click();
    expect((await downloadBackup(page)).degreePlans).toMatchObject(expected);
  });
}

test("an older degree keeps 128 credits for review until the user corrects them", async ({ page }) => {
  const row = { id: "row", label: "Transfer Credit", title: "Example", credits: 128 };
  const raw = JSON.stringify({ ...emptyUserData(), degreePlans: [{ id: "degree", completed: [row] }] });
  await page.addInitScript(({ key, raw }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
  }, { key: storageKey, raw });
  await page.goto("/degree");
  const credits = page.getByLabel("Credits for Transfer Credit");
  await expect(credits).toHaveValue("128");
  await expect(credits).toHaveAccessibleDescription(/128.*Review/);
  await page.getByLabel("Plan name").fill("Updated");
  const expected = [{ name: "Updated", completed: [row] }];
  await expect.poll(async () => JSON.parse((await stored(page))!).degreePlans).toMatchObject(expected);
  await page.reload();
  await expect(credits).toHaveValue("128");
  await page.locator('a[href="/settings"]:visible').click();
  expect((await downloadBackup(page)).degreePlans).toMatchObject(expected);
  await page.goto("/degree");
  await credits.fill("4");
  await expect(credits).toHaveAccessibleDescription("");
  await expect.poll(async () => JSON.parse((await stored(page))!).degreePlans[0].completed[0].credits).toBe(4);
});

test("an older degree with negative or missing credits stays editable and keeps both rows", async ({ page }) => {
  const rows = [
    { id: "negative", label: "Negative Credit", title: "Example", credits: -4 },
    { id: "missing", label: "Missing Credit", title: "Example", credits: null },
  ];
  const raw = JSON.stringify({ ...emptyUserData(), degreePlans: [{ id: "degree", completed: rows }] });
  await page.addInitScript(({ key, raw }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
  }, { key: storageKey, raw });
  await page.goto("/degree");
  await expect(page.getByLabel("Credits for Negative Credit")).toHaveValue("0");
  await expect(page.getByLabel("Credits for Missing Credit")).toHaveValue("4");
  await page.getByLabel("Plan name").fill("Updated");
  const expected = [{
    name: "Updated",
    completed: [{ id: "negative", credits: 0 }, { id: "missing", credits: 4 }],
  }];
  await expect.poll(async () => JSON.parse((await stored(page))!).degreePlans).toMatchObject(expected);
  await page.reload();
  await expect(page.getByLabel("Plan name")).toHaveValue("Updated");
  await page.locator('a[href="/settings"]:visible').click();
  expect((await downloadBackup(page)).degreePlans).toMatchObject(expected);
});

test("the degree editor rejects unsafe credits and saves a fractional edit", async ({ page }) => {
  const row = { id: "row", key: { subject: "TEST", number: "1000" }, label: "TEST 1000", title: "Example", credits: 4 };
  const raw = JSON.stringify({ ...emptyUserData(), degreePlans: [{ id: "degree", completed: [row] }] });
  await page.addInitScript(({ key, raw }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
  }, { key: storageKey, raw });
  await page.goto("/degree");
  const credits = page.getByLabel("Credits for TEST 1000");
  await expect(credits).toHaveValue("4");
  for (const invalid of ["100", "3000000000", "-1"]) {
    await credits.fill(invalid);
    await expect(credits).toHaveValue("4");
  }
  await credits.fill("0.5");
  await expect.poll(async () => JSON.parse((await stored(page))!).degreePlans[0].completed[0].credits).toBe(0.5);
  await page.reload();
  await expect(credits).toHaveValue("0.5");
});

test("removing a recovered semester leaves its sibling and the original save intact", async ({ page }) => {
  const term = { id: "shared", year: 2027, season: "spring", courses: [] };
  const degree = { id: "degree", terms: [term, { ...term, year: 2028 }] };
  const raw = JSON.stringify({ ...emptyUserData(), degreePlans: [degree] });
  await page.addInitScript(({ key, raw }) => localStorage.setItem(key, raw), { key: storageKey, raw });
  await page.goto("/degree");
  await expect(page.getByText(/Changes are only in this tab/)).toBeVisible();
  const remove = page.getByRole("button", { name: "Remove semester" });
  await expect(remove).toHaveCount(2);
  await remove.first().click();
  await expect(remove).toHaveCount(1);
  await expect(page.locator('input[value="2028"]')).toBeVisible();
  expect(await stored(page)).toBe(raw);
});

async function seedWatchlist(page: Page, crns = ["12345", "12346"]) {
  const data = emptyUserData();
  Object.assign(data.preferences, {
    selectedTermCode: termCode, showWeekends: true, watchlistIntervalMinutes: 1, notificationsEnabled: true,
  });
  data.watchlist = crns.map((crn) => ({
    crn, termCode, courseKey: { subject: "TEST", number: "1000" }, courseTitle: "Example",
    sectionLabel: "Lecture", addedAt: 1, lastSeatsRemaining: 0, lastWaitlistRemaining: 0,
    seatCapacity: 20, notifyOnWaitlist: false,
  }));
  await page.addInitScript(({ key, json }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, json);
  }, { key: storageKey, json: JSON.stringify(data) });
}

for (const failure of ["unsaved watchlist", "rejected upload", "network error"]) {
  test(`failed alert setup after ${failure} leaves nothing to upload on the next save`, async ({ page }) => {
    await seedWatchlist(page, ["12345"]);
    await page.addInitScript(({ pause, key }) => {
      Object.defineProperty(Notification, "permission", { value: "granted" });
      let active = false;
      const subscription = {
        toJSON: () => ({ endpoint: "https://example.invalid/push" }),
        unsubscribe: async () => { active = false; return true; },
      };
      Object.defineProperties(PushManager.prototype, {
        getSubscription: { value: async () => {
          if (!JSON.parse(localStorage.getItem(key)!).preferences.notificationsEnabled) {
            sessionStorage.setItem("afterSave", active ? "subscribed" : "off");
          }
          return active ? subscription : null;
        } },
        subscribe: { value: async () => {
          if (pause) {
            sessionStorage.setItem("subscribing", "yes");
            await new Promise<void>((resolve) => window.addEventListener("finishSubscribe", () => resolve(), { once: true }));
          }
          active = true;
          return subscription;
        } },
      });
    }, { pause: failure === "unsaved watchlist", key: storageKey });
    let uploads = 0;
    await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true, publicKey: "AQ" } }));
    await page.route("**/api/push/subscribe", (route) => {
      uploads++;
      if (failure === "network error") return route.abort();
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto("/watchlist");
    const alerts = page.getByLabel("Also alert when this browser is closed");
    await alerts.click();
    if (failure === "unsaved watchlist") {
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("subscribing"))).toBe("yes");
      await denyWrites(page);
      await page.getByRole("button", { name: "Remove" }).click();
      await expect(page.getByRole("main").getByRole("alert")).toContainText("Changes are only in this tab");
      await page.evaluate(() => window.dispatchEvent(new Event("finishSubscribe")));
      await expect(page.getByText(/The watchlist changed/)).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event("restoreWrites")));
    } else {
      await expect(page.getByText("Could not save the push subscription.")).toBeVisible({ timeout: 10_000 });
    }
    await expect(alerts).not.toBeChecked();
    await page.getByLabel("Browser notifications").uncheck();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("afterSave"))).not.toBeNull();
    expect(await page.evaluate(() => sessionStorage.getItem("afterSave"))).toBe("off");
    expect(uploads).toBe(failure === "unsaved watchlist" ? 0 : 1);
  });
}

test("a subscribed browser pauses timers and uploads until the edited watchlist saves", async ({ page }) => {
  await page.clock.install();
  await seedWatchlist(page);
  await page.addInitScript(() => {
    Object.defineProperty(PushManager.prototype, "getSubscription", {
      value: async () => ({ toJSON: () => ({ endpoint: "https://example.invalid/push" }) }),
    });
  });
  const uploads: string[][] = [];
  let checks = 0;
  await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true } }));
  await page.route("**/api/push/subscribe", (route) => {
    uploads.push(route.request().postDataJSON().watchlist.map((row: { crn: string }) => row.crn));
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/banner/watch", (route) => {
    checks++;
    return route.fulfill({ json: { sections: [] } });
  });
  await page.goto("/watchlist");
  await expect(page.getByLabel("Also alert when this browser is closed")).toBeChecked();
  await expect.poll(() => uploads).toEqual([["12345", "12346"]]);
  const original = await stored(page);
  await denyWrites(page);
  await page.getByRole("button", { name: "Remove" }).first().click();
  const warning = page.getByRole("main").getByRole("alert");
  await expect(warning).toContainText("Changes are only in this tab");
  await page.clock.fastForward(61_000);
  expect(await stored(page)).toBe(original);
  expect(checks).toBe(0);
  expect(uploads).toEqual([["12345", "12346"]]);

  await page.evaluate(() => window.dispatchEvent(new Event("restoreWrites")));
  await page.getByLabel("Browser notifications").uncheck();
  await expect(warning).toHaveCount(0);
  await expect.poll(() => uploads).toEqual([["12345", "12346"], ["12346"]]);
  expect(JSON.parse((await stored(page))!).watchlist).toEqual([expect.objectContaining({ crn: "12346" })]);
  await page.clock.fastForward(61_000);
  await expect.poll(() => checks).toBe(1);
});

async function holdWrites(page: Page) {
  await page.evaluate((key) => new Promise<void>((resolve, reject) => {
    void navigator.locks.request(key, () => new Promise<void>((release) => {
      window.addEventListener("releaseWrites", () => release(), { once: true });
      resolve();
    })).catch(reject);
  }), storageKey);
}

function pendingWrites(page: Page) {
  return page.evaluate(async (key) => {
    const { pending } = await navigator.locks.query();
    return pending?.filter((lock) => lock.name === key).length;
  }, storageKey);
}

for (const interruption of ["delayed lookup", "failed upload"]) {
  test(`a saved last watch removal retries after a ${interruption} and a preference save`, async ({ page }) => {
    await seedWatchlist(page, ["12345"]);
    await page.addInitScript(() => {
      Object.defineProperty(PushManager.prototype, "getSubscription", {
        value: async () => {
          if (sessionStorage.getItem("delayLookup")) {
            sessionStorage.setItem("delayLookup", "waiting");
            await new Promise<void>((resolve) => window.addEventListener("releaseLookup", () => resolve(), { once: true }));
            sessionStorage.removeItem("delayLookup");
          }
          return { toJSON: () => ({ endpoint: "https://example.invalid/push" }) };
        },
      });
    });
    const uploads: string[][] = [];
    const intervals: number[] = [];
    await page.route("**/api/push/vapid", (route) => route.fulfill({ json: { configured: true } }));
    await page.route("**/api/push/subscribe", (route) => {
      const body = route.request().postDataJSON();
      uploads.push(body.watchlist.map((row: { crn: string }) => row.crn));
      intervals.push(body.intervalMinutes);
      const fail = interruption === "failed upload" && uploads.length === 2;
      return route.fulfill({ status: fail ? 503 : 200, json: {} });
    });
    await page.goto("/watchlist");
    await expect(page.getByLabel("Also alert when this browser is closed")).toBeChecked();
    await expect.poll(() => uploads).toEqual([["12345"]]);
    const delayed = interruption === "delayed lookup";
    if (delayed) await page.evaluate(() => sessionStorage.setItem("delayLookup", "next"));
    await page.getByRole("button", { name: "Remove" }).click();
    await expect.poll(async () => JSON.parse((await stored(page))!).watchlist).toEqual([]);
    if (delayed) {
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("delayLookup"))).toBe("waiting");
    } else {
      await expect.poll(() => uploads).toEqual([["12345"], []]);
    }
    await holdWrites(page);
    await page.getByLabel("Browser notifications").uncheck();
    await expect.poll(() => pendingWrites(page)).toBe(1);
    if (delayed) {
      await page.evaluate(() => window.dispatchEvent(new Event("releaseLookup")));
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("delayLookup"))).toBeNull();
      expect(uploads).toEqual([["12345"]]);
    }
    await page.evaluate(() => window.dispatchEvent(new Event("releaseWrites")));
    await expect.poll(async () => JSON.parse((await stored(page))!).preferences.notificationsEnabled).toBe(false);
    await expect.poll(() => uploads).toEqual(delayed ? [["12345"], []] : [["12345"], [], []]);

    // After success, only a relevant change should send the empty list again.
    await page.locator('a[href="/settings"]:visible').click();
    await page.getByLabel("Show Saturday").uncheck();
    await expect.poll(async () => JSON.parse((await stored(page))!).preferences.showWeekends).toBe(false);
    await page.getByLabel("Minutes between seat checks").fill("2");
    await expect.poll(() => intervals).toEqual(delayed ? [1, 1, 2] : [1, 1, 1, 2]);
    expect(uploads.at(-1)).toEqual([]);
  });
}

test("opening a course in another tab keeps the original schedule editable", async ({ page, context }) => {
  await page.goto("/schedule");
  await page.getByRole("button", { name: "New plan" }).click();
  await expect.poll(async () => JSON.parse((await stored(page))!).plans).toMatchObject([{ name: "Plan 1" }]);

  const other = await context.newPage();
  const key = { subject: "TEST", number: "1000" };
  const course = {
    ...key, title: "Example", description: "", minCredits: 4, maxCredits: 4,
    attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true,
  };
  await other.route("**/api/catalog/202730", (route) => route.fulfill({ json: { ...catalog, courses: [course] } }));
  await other.route("**/api/banner/course?*", (route) => route.abort());
  await other.goto("/course/202730/TEST/1000");
  await expect(other.getByRole("heading", { name: "Example", exact: true })).toBeVisible();
  const recents = [{ termCode, key }];
  await expect.poll(async () => JSON.parse((await stored(page))!).recents).toMatchObject(recents);
  await page.getByLabel("Plan name").fill("Revised");
  await expect.poll(async () => JSON.parse((await stored(page))!)).toMatchObject({
    plans: [{ name: "Revised" }], recents,
  });
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Plan name")).toHaveValue("Revised");
});

test("rapid edits queued in one tab save against the preceding revision", async ({ page }) => {
  await page.goto("/settings");
  await expect.poll(() => stored(page)).toBeTruthy();
  await holdWrites(page);
  await page.getByLabel("Calendar starts").fill("10");
  await expect.poll(() => pendingWrites(page)).toBe(1);
  await page.getByLabel("Show Saturday").check();
  await page.getByLabel("Calendar ends").fill("20");
  await page.evaluate(() => window.dispatchEvent(new Event("releaseWrites")));
  await expect.poll(async () => JSON.parse((await stored(page))!).preferences).toMatchObject({
    calendarStartHour: 10, calendarEndHour: 20, showWeekends: true,
  });
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
});

for (const action of ["import", "erase"]) {
  test(`a confirmed ${action} pauses edits and other replacements until the write settles`, async ({ page }) => {
    await page.goto("/settings");
    await expect.poll(() => stored(page)).toBeTruthy();
    await holdWrites(page);
    const original = await stored(page);
    const weekends = page.getByLabel("Show Saturday");
    const erase = page.getByRole("button", { name: "Erase local data", includeHidden: true });
    const importButton = page.getByRole("button", { name: "Import JSON" });
    if (action === "import") {
      const picker = page.waitForEvent("filechooser");
      await importButton.press("Enter");
      page.once("dialog", (dialog) => dialog.accept());
      const data = { ...emptyUserData(), searchHistory: ["replacement"] };
      await (await picker).setFiles(backupFile(JSON.stringify(data)));
    } else {
      await erase.click();
      await page.getByRole("button", { name: "Erase", exact: true }).click();
    }
    await expect.poll(() => pendingWrites(page)).toBe(1);
    await expect(page.getByText("Saving your data. Editing is paused.")).toBeVisible();
    await expect(weekends).toBeDisabled();
    await expect(page.locator("#term-select")).toBeDisabled();
    await expect(page.locator('input[type="file"]')).toBeDisabled();
    await expect(erase).toBeDisabled();
    // Try the edit at its on-screen location and verify keyboard focus is blocked too.
    await weekends.click({ force: true });
    await weekends.focus();
    await expect(weekends).not.toBeFocused();
    await expect(weekends).not.toBeChecked();
    expect(await stored(page)).toBe(original);
    await page.evaluate(() => window.dispatchEvent(new Event("releaseWrites")));
    await expect(page.getByRole("status")).toHaveText(action === "import" ? "Imported your data." : "Cleared local data.");
    await expect(weekends).toBeEnabled();
    await expect(action === "import" ? importButton : erase).toBeFocused();
    await page.reload();
    await expect(weekends).not.toBeChecked();
    expect(JSON.parse((await stored(page))!).searchHistory).toEqual(action === "import" ? ["replacement"] : []);
    await weekends.check();
    await expect.poll(async () => JSON.parse((await stored(page))!).preferences.showWeekends).toBe(true);
  });

  test(`another tab cannot overwrite a confirmed ${action} with an overlapping or later edit`, async ({ page, context }) => {
    await page.clock.install();
    await seedWatchlist(page);
    let checks = 0;
    await context.route("**/api/banner/watch", (route) => {
      checks++;
      return route.fulfill({ json: { sections: [] } });
    });
    await page.goto("/settings");
    await expect(page.getByLabel("Show Saturday")).toBeChecked();
    await page.evaluate((key) => navigator.locks.request(key, () => {}), storageKey);
    const stale = await context.newPage();
    await stale.goto("/settings");
    await expect(stale.getByLabel("Show Saturday")).toBeChecked();
    await stale.evaluate((key) => navigator.locks.request(key, () => {}), storageKey);

    await holdWrites(page);
    const original = await stored(page);
    if (action === "import") {
      page.once("dialog", (dialog) => dialog.accept());
      const replacement = { ...emptyUserData(), searchHistory: ["replacement"] };
      await page.locator('input[type="file"]').setInputFiles(backupFile(JSON.stringify(replacement)));
    } else {
      await page.getByRole("button", { name: "Erase local data" }).click();
      await page.getByRole("button", { name: "Erase", exact: true }).click();
    }
    // Both tabs have the same revision. Neither writer can commit until we release the lock.
    await expect.poll(() => pendingWrites(page)).toBe(1);
    await expect(page.getByText("Saving your data. Editing is paused.")).toBeVisible();
    await expect(page.getByRole("status", { includeHidden: true })).toBeEmpty();
    await expect(page.getByLabel("Show Saturday")).toBeChecked();
    await stale.getByLabel("Calendar starts").fill("9");
    await expect.poll(() => pendingWrites(page)).toBe(2);
    expect(await stored(page)).toBe(original);
    await page.evaluate(() => window.dispatchEvent(new Event("releaseWrites")));
    await expect(page.getByRole("status")).toHaveText(action === "import" ? "Imported your data." : "Cleared local data.");
    await page.evaluate((key) => navigator.locks.request(key, () => {}), storageKey);
    const replacement = await stored(page);
    expect(JSON.parse(replacement!)).toMatchObject({
      watchlist: [], searchHistory: action === "import" ? ["replacement"] : [],
    });
    await expect(stale.getByRole("main").getByRole("alert")).toContainText("Data changed in another tab");
    await page.clock.fastForward(61_000);
    await stale.getByLabel("Calendar starts").fill("10");
    await expect(stale.getByLabel("Calendar starts")).toHaveValue("10");
    expect(await stored(stale)).toBe(replacement);
    expect(checks).toBe(0);
    await stale.reload();
    await expect(stale.getByLabel("Show Saturday")).not.toBeChecked();
    await expect(stale.getByText("Data changed in another tab", { exact: false })).toHaveCount(0);
  });
}
