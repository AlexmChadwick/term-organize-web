import { expect, test } from "@playwright/test";

const watch = {
  termCode: "202730", crn: "12345", courseKey: { subject: "CS", number: "3000" },
  sectionLabel: "Lecture 01", courseTitle: "Algorithms and Data", addedAt: 1,
  lastSeatsRemaining: 0, lastWaitlistRemaining: 0, seatCapacity: 20,
  lastCheckedAt: 1, notifyOnWaitlist: true,
};
const section = {
  subject: "CS", number: "3000", crn: "12345", classType: "Lecture", sectionNumber: "01",
  seatsRemaining: 1, seatCapacity: 20, waitlistCount: 0, waitlistRemaining: 0,
};

for (const worker of ["unregistered", "rejects display"]) {
  test(`a partial check finishes and can run again when the worker is ${worker}`, async ({ page }) => {
    await page.addInitScript(({ watch, worker }) => {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        preferences: {
          selectedTermCode: watch.termCode, autoRefreshSeats: false,
          notificationsEnabled: true,
        },
        watchlist: [watch, { ...watch, termCode: "202710" }],
      }));
      const registration = {
        active: {},
        pushManager: { getSubscription: async () => null },
        showNotification: async () => {
          sessionStorage.setItem("display", "worker");
          throw new Error("Display failed");
        },
      };
      Object.defineProperty(navigator, "serviceWorker", { value: {
        ready: new Promise(() => {}),
        register: async () => { throw new Error("Registration failed"); },
        getRegistration: async () => worker === "unregistered" ? undefined : registration,
      } });
      Object.defineProperty(window, "PushManager", { value: {} });
      window.Notification = class {
        static permission = "granted";
        onclick?: () => void;
        onshow?: () => void;
        constructor() {
          sessionStorage.setItem("display", "fallback");
          queueMicrotask(() => this.onshow?.());
          window.addEventListener("notification-click", () => this.onclick?.());
        }
        close() {}
      } as unknown as typeof Notification;
    }, { watch, worker });
    let checks = 0;
    await page.route("**/api/banner/watch", route => {
      if (route.request().postDataJSON().term === "202710") {
        return route.fulfill({ status: 502, json: { error: "Unavailable" } });
      }
      checks++;
      return route.fulfill({ json: { sections: [section] } });
    });
    await page.goto("/watchlist");
    await expect(page.getByText("Full", { exact: true })).toBeVisible();
    const status = page.getByRole("status");
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expect(status).toBeEmpty();
    const check = page.getByRole("button", { name: "Check now" });
    await check.click();
    await expect.poll(() => checks).toBe(1);
    await expect(page.getByText("1 of 20 open")).toBeVisible();
    await expect(status).toHaveText("1 seat alert. Could not check 202710. Try again later.");
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("display")))
      .toBe(worker === "unregistered" ? "fallback" : "worker");
    await check.click();
    await expect(status).toHaveText("Could not check 202710. Try again later.");
    expect(checks).toBe(2);
    if (worker === "unregistered") {
      await expect(page.getByRole("button", { name: "Retry enrollment" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Remove subscription" })).toHaveCount(0);
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(page.getByText("1 of 20 open")).toHaveCount(0);
      await expect(page.getByText(/Removed sections may still send alerts/)).toHaveCount(0);
      await page.evaluate(() => window.dispatchEvent(new Event("notification-click")));
      await expect(page).toHaveURL(/\/section\/202730\/12345$/);
    }
  });
}

test("reopening the tab uses the background check before comparing availability", async ({ page }) => {
  await page.addInitScript(watch => {
    localStorage.setItem("term-organize.user.v1", JSON.stringify({
      preferences: {
        selectedTermCode: watch.termCode, autoRefreshSeats: false,
        notificationsEnabled: true, backgroundRefreshEnabled: true,
      },
      watchlist: [watch],
    }));
    const subscription = { endpoint: "https://push.example/one", keys: { auth: "a", p256dh: "p" } };
    const registration = {
      active: {},
      pushManager: { getSubscription: async () => ({ toJSON: () => subscription }) },
      showNotification: async () => {
        const count = Number(sessionStorage.getItem("notifications"));
        sessionStorage.setItem("notifications", String(count + 1));
      },
    };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration, getRegistration: async () => registration,
    } });
    Object.defineProperty(window, "PushManager", { value: {} });
    Object.defineProperty(window, "Notification", { value: { permission: "granted" } });
  }, watch);
  let background = { ...watch, checkVersion: 2, lastCheckedAt: 2, lastNotifiedAt: 2, lastSeatsRemaining: 1 };
  await page.route("**/api/push/check", route => {
    const { checks, receipts } = route.request().postDataJSON();
    if (checks) {
      expect(checks[0].checkVersion).toBe(background.checkVersion);
      background = { ...checks[0], checkVersion: background.checkVersion + 1 };
    }
    if (receipts) {
      expect(receipts[0]).toMatchObject({ delivered: true, token: claimToken });
      background = { ...background, checkVersion: background.checkVersion + 1, lastNotifiedAt: 4, pendingDelivery: undefined } as typeof background;
    }
    const tokens = checks?.[0].pendingDelivery ? { [claimId]: claimToken } : undefined;
    return route.fulfill({ json: { revision: 1, watchlist: [background], accepted: checks || receipts ? [claimId] : [], tokens } });
  });
  let seatsRemaining = 1;
  await page.route("**/api/banner/watch", route => route.fulfill({ json: { sections: [{ ...section, seatsRemaining }] } }));
  await page.goto("/watchlist");
  await expect(page.getByText("Full", { exact: true })).toBeVisible();
  const check = page.getByRole("button", { name: "Check now" });
  const notifications = () => page.evaluate(() => Number(sessionStorage.getItem("notifications")));
  await check.click();
  await expect(page.getByRole("status")).toHaveText("Checked. No new openings.");
  await expect(page.getByText("1 of 20 open")).toBeVisible();
  expect(await notifications()).toBe(0);
  seatsRemaining = 0;
  await check.click();
  await expect(page.getByText("Full", { exact: true })).toBeVisible();
  seatsRemaining = 1;
  await check.click();
  await expect(page.getByRole("status")).toHaveText("1 seat alert.");
  await expect.poll(notifications).toBe(1);
});

test("automatic failures replace manual success and identical summaries stay quiet", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(watch => {
    localStorage.setItem("term-organize.user.v1", JSON.stringify({
      preferences: {
        selectedTermCode: watch.termCode, autoRefreshSeats: true, watchlistIntervalMinutes: 1,
        backgroundRefreshEnabled: false,
      },
      watchlist: [watch],
    }));
  }, watch);
  let requests = 0;
  await page.route("**/api/banner/watch", route => ++requests === 1
    ? route.fulfill({ json: { sections: [{ ...section, seatsRemaining: 0 }] } })
    : route.fulfill({ status: 503, json: {} }));
  await page.goto("/watchlist");
  await expect(page.getByText("Full", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check now" }).click();
  const status = page.getByRole("status");
  await expect(status).toHaveText("Checked. No new openings.");
  await page.clock.fastForward(60_000);
  await expect(status).toHaveText("Could not check 202730. Try again later.");
  await status.evaluate(node => {
    new MutationObserver(() => node.setAttribute("data-repeated", "yes"))
      .observe(node, { childList: true, characterData: true, subtree: true });
  });
  const response = page.waitForResponse("**/api/banner/watch");
  await page.clock.fastForward(60_000);
  await response;
  await expect(page.getByRole("button", { name: "Check now" })).toBeEnabled();
  expect(requests).toBe(3);
  await expect(status).not.toHaveAttribute("data-repeated");
});

test("a second tab cannot restore a removed watch during a check or after reload", async ({ page, context }) => {
  await context.addInitScript(watch => {
    if (!localStorage.getItem("term-organize.user.v1")) {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        preferences: { selectedTermCode: watch.termCode, autoRefreshSeats: false, backgroundRefreshEnabled: true },
        watchlist: [watch],
      }));
    }
    const subscription = { endpoint: "https://push.example/one", toJSON: () => ({ endpoint: "https://push.example/one" }) };
    const registration = { active: {}, pushManager: { getSubscription: async () => subscription } };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration, getRegistration: async () => registration,
    } });
    Object.defineProperty(window, "PushManager", { value: {} });
  }, watch);
  let revision = 1;
  let watchlist = [{ ...watch, checkVersion: 1 }];
  const edits: unknown[] = [];
  await context.route("**/api/push/check", route =>
    route.fulfill({ json: { revision, watchlist, accepted: [] } }));
  await context.route("**/api/push/subscribe", route => {
    const body = route.request().postDataJSON();
    edits.push(body.watchlist);
    if (body.baseRevision !== revision) return route.fulfill({ status: 409 });
    revision = body.revision;
    watchlist = body.watchlist;
    return route.fulfill({ json: { ok: true, watchlist } });
  });
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  const other = await context.newPage();
  await other.route("**/api/banner/watch", async route => {
    await blocked;
    await route.fulfill({ json: { sections: [section] } });
  });
  for (const tab of [page, other]) {
    await tab.goto("/watchlist");
    await expect(tab.getByText("Full", { exact: true })).toBeVisible();
  }
  const request = other.waitForRequest("**/api/banner/watch");
  await other.getByRole("button", { name: "Check now" }).click();
  await request;
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => watchlist).toEqual([]);
  finish();
  await expect(other.getByRole("status")).toHaveText("Checked. No new openings.");
  await expect(other.getByText(/Open a section and choose Watch seats/)).toBeVisible();
  await other.getByRole("button", { name: "Check now" }).click();
  await other.reload();
  await expect(other.getByText(/Open a section and choose Watch seats/)).toBeVisible();
  expect(await other.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).watchlist)).toEqual([]);
  expect(edits.length).toBeGreaterThan(0);
  expect(edits.every(edit => Array.isArray(edit) && edit.length === 0)).toBe(true);
});

test("closed-browser removal stays retryable after a server failure and reload", async ({ page }) => {
  // Exercise the manual retry without racing the automatic backoff.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1_000);
  await page.addInitScript(watch => {
    if (!localStorage.getItem("term-organize.user.v1")) {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        preferences: { selectedTermCode: watch.termCode, autoRefreshSeats: false },
        watchlist: [watch],
      }));
    }
    const subscription = {
      endpoint: "https://push.example/retry",
      toJSON: () => ({ endpoint: "https://push.example/retry" }),
      unsubscribe: async () => {
        localStorage.setItem("test-unsubscribed", "true");
        return true;
      },
    };
    const registration = {
      active: {},
      pushManager: { getSubscription: async () => localStorage.getItem("test-unsubscribed") ? null : subscription },
    };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration, getRegistration: async () => registration,
    } });
    Object.defineProperty(window, "PushManager", { value: {} });
  }, watch);
  let seatsRemaining = 1;
  await page.route("**/api/banner/watch", route => route.fulfill({ json: { sections: [{ ...section, seatsRemaining }] } }));
  const attempts: string[] = [];
  let available = false;
  await page.route("**/api/push/check", route => route.fulfill({ json: { revision: 1, watchlist: [], accepted: [] } }));
  await page.route("**/api/push/vapid", route => route.fulfill({ json: { configured: true } }));
  await page.route("**/api/push/unsubscribe", route => {
    attempts.push(route.request().postDataJSON().endpoint);
    return !available
      ? route.fulfill({ status: 503, json: { error: "Unavailable" } })
      : route.fulfill({ json: { ok: true } });
  });
  await page.goto("/watchlist");
  const toggle = page.getByRole("checkbox", { name: "Also alert when this browser is closed" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  const retry = page.getByRole("button", { name: "Retry removal" });
  await expect(retry).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(page.getByText("Closed-browser alerts are off.")).toHaveCount(0);
  const check = page.getByRole("button", { name: "Check now" });
  await check.click();
  await expect(page.getByText("1 of 20 open")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("1 seat alert.");
  seatsRemaining = 0;
  await check.click();
  await expect(page.getByText("Full", { exact: true })).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleDescription("Could not confirm removal. Closed-browser alerts may still be active.");
  seatsRemaining = 2;
  await check.click();
  await expect(page.getByText("2 of 20 open")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("1 seat alert.");
  available = true;
  await retry.click();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).not.toHaveAttribute("aria-describedby");
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(attempts).toEqual(["https://push.example/retry", "https://push.example/retry"]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).preferences.backgroundRefreshEnabled)).toBe(false);
});

test("removal without a worker reports a lookup failure and keeps the enrollment controls", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.push-enrollment", "confirmed");
    Object.defineProperty(window, "PushManager", { value: {} });
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => undefined, getRegistration: async () => undefined,
    } });
  });
  await page.route("**/api/push/vapid", route => route.fulfill({ json: { configured: true } }));
  await page.goto("/watchlist");
  const remove = page.getByRole("button", { name: "Remove subscription" });
  await remove.click();
  await expect(page.getByText(/Could not look up the browser subscription/)).toBeVisible();
  await expect(remove).toBeEnabled();
  await expect(page.getByRole("button", { name: "Retry enrollment" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Retry removal" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("term-organize.pending-unsubscribe"))).toBeNull();
});

test("removal finds no subscription once the worker is active and says so", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.push-enrollment", "confirmed");
    localStorage.setItem("term-organize.user.v1", JSON.stringify({ preferences: { backgroundRefreshEnabled: true } }));
    const registration = { active: {}, pushManager: { getSubscription: async () => null } };
    Object.defineProperty(window, "PushManager", { value: {} });
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration,
      getRegistration: async () => sessionStorage.getItem("worker-active") ? registration : undefined,
    } });
  });
  let unsubscribes = 0;
  await page.route("**/api/push/unsubscribe", route => {
    unsubscribes++;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/push/vapid", route => route.fulfill({ json: { configured: true } }));
  await page.goto("/watchlist");
  const remove = page.getByRole("button", { name: "Remove subscription" });
  await expect(remove).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("worker-active", "true"));
  await remove.click();
  await expect(page.getByText("This browser has no push subscription.")).toBeVisible();
  await expect(page.getByText(/Could not look up the browser subscription/)).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry enrollment" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Also alert when this browser is closed" })).not.toBeChecked();
  expect(unsubscribes).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem("term-organize.push-enrollment"))).toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).preferences.backgroundRefreshEnabled)).toBe(false);
});

test("removal of a replaced endpoint leaves the new subscription enabled after reconciliation", async ({ page }) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1_000);
  await installPushBrowser(page);
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.pending-unsubscribe", "https://push.example/old");
  });
  const removals: string[] = [];
  await page.route("**/api/push/unsubscribe", route => {
    removals.push(route.request().postDataJSON().endpoint);
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/push/check", route => {
    expect(route.request().postDataJSON().subscription.endpoint).toBe("https://push.example/test");
    return route.fulfill({ json: { revision: 1, watchlist: [], accepted: [] } });
  });
  await page.goto("/watchlist");
  const retry = page.getByRole("button", { name: "Retry removal" });
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByText("Previous subscription removed.")).toBeVisible();
  const toggle = page.getByRole("checkbox", { name: "Also alert when this browser is closed" });
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect(page.getByText("Closed-browser alerts are off.")).toHaveCount(0);
  expect(removals).toEqual(["https://push.example/old"]);
  expect(await page.evaluate(() => localStorage.getItem("term-organize.pending-unsubscribe"))).toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).preferences.backgroundRefreshEnabled)).toBe(true);
});

test("pending removal retries automatically outside the watchlist and stops on success", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.pending-unsubscribe", "https://push.example/retry");
    localStorage.setItem("term-organize.user.v1", JSON.stringify({ preferences: { watchlistIntervalMinutes: 7 } }));
    const registration = { active: {}, pushManager: { getSubscription: async () => null } };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration, getRegistration: async () => registration,
    } });
    Object.defineProperty(window, "PushManager", { value: {} });
  });
  let attempts = 0;
  await page.route("**/api/push/unsubscribe", route => {
    expect(route.request().postDataJSON().endpoint).toBe("https://push.example/retry");
    attempts++;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings");
  await expect(page.getByRole("spinbutton", { name: "Minutes between seat checks" })).toHaveValue("7");
  await page.clock.fastForward(3_000);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("term-organize.pending-unsubscribe"))).toBeNull();
  await page.clock.fastForward(120_000);
  expect(attempts).toBe(1);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).preferences.backgroundRefreshEnabled)).toBe(false);
});

test("a failed first enrollment stays unchecked across reload and can be retried or removed", async ({ page }) => {
  await page.addInitScript(watch => {
    if (!localStorage.getItem("term-organize.user.v1")) {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        preferences: { selectedTermCode: watch.termCode, autoRefreshSeats: false },
        watchlist: [watch],
      }));
    }
    const endpoint = "https://push.example/enroll";
    const subscription = {
      endpoint, toJSON: () => ({ endpoint }),
      unsubscribe: async () => { localStorage.removeItem("browser-push"); return true; },
    };
    const registration = { active: {}, pushManager: {
      subscribe: async () => { localStorage.setItem("browser-push", "yes"); return subscription; },
      getSubscription: async () => localStorage.getItem("browser-push") ? subscription : null,
    } };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration, getRegistration: async () => registration,
    } });
    Object.defineProperty(window, "PushManager", { value: {} });
    Object.defineProperty(window, "Notification", { value: { permission: "granted" } });
  }, watch);
  let enrollment = 0;
  let saves = 0;
  await page.route("**/api/push/vapid", route => route.fulfill({ json: { configured: true, publicKey: "test" } }));
  await page.route("**/api/push/check", route => enrollment
    ? route.fulfill({ json: { revision: enrollment, watchlist: [{ ...watch, checkGeneration: enrollment, checkVersion: 1 }], accepted: [] } })
    : route.fulfill({ status: 404, json: { missing: true } }));
  await page.route("**/api/push/subscribe", route => {
    if (++saves === 1) return route.fulfill({ status: 503, json: {} });
    const body = route.request().postDataJSON();
    enrollment = body.revision;
    return route.fulfill({ json: { ok: true, watchlist: [{ ...watch, checkGeneration: enrollment, checkVersion: 1 }] } });
  });
  await page.route("**/api/push/unsubscribe", route => {
    enrollment = 0;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/watchlist");
  const toggle = page.getByRole("checkbox", { name: "Also alert when this browser is closed" });
  await toggle.click();
  await expect(page.getByText("Could not save the push subscription.")).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "Retry enrollment" }).click();
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).watchlist[0].checkGeneration)).toBe(enrollment);
  await toggle.click();
  await expect(page.getByText("Closed-browser alerts are off.")).toBeVisible();
  await page.reload();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect(enrollment).toBe(0);
  expect(saves).toBe(2);
});

async function installPushBrowser(page: import("@playwright/test").Page, options = { timer: false, rejectDisplay: false }) {
  await page.addInitScript(({ watch, options }) => {
    if (!localStorage.getItem("term-organize.user.v1")) {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        preferences: {
          selectedTermCode: watch.termCode, autoRefreshSeats: options.timer, watchlistIntervalMinutes: 1,
          notificationsEnabled: true, backgroundRefreshEnabled: true,
        },
        watchlist: [watch],
      }));
    }
    const endpoint = "https://push.example/test";
    const subscription = { endpoint, toJSON: () => ({ endpoint, keys: { auth: "a", p256dh: "p" } }) };
    const registration = {
      active: {}, pushManager: { getSubscription: async () => subscription },
      showNotification: async () => {
        sessionStorage.setItem("displays", String(Number(sessionStorage.getItem("displays")) + 1));
        if (options.rejectDisplay) throw new Error("Display failed");
      },
    };
    Object.defineProperty(navigator, "serviceWorker", { value: {
      register: async () => registration, getRegistration: async () => registration,
    } });
    Object.defineProperty(window, "PushManager", { value: {} });
    Object.defineProperty(window, "Notification", { value: { permission: "granted" } });
  }, { watch, options });
}

test("importing a backup with closed alerts off still syncs removals for this browser", async ({ page }) => {
  await installPushBrowser(page);
  let revision = 1;
  let watchlist = [{ ...watch, checkGeneration: 1, checkVersion: 1 }];
  await page.route("**/api/push/check", route =>
    route.fulfill({ json: { revision, watchlist, accepted: [] } }));
  await page.route("**/api/push/subscribe", route => {
    const edit = route.request().postDataJSON();
    revision = edit.revision;
    watchlist = edit.watchlist.map((item: typeof watch) => ({ ...item, checkGeneration: 1, checkVersion: 1 }));
    return route.fulfill({ json: { ok: true, watchlist } });
  });
  await page.goto("/settings");
  await expect(page.getByRole("spinbutton", { name: "Minutes between seat checks" })).toHaveValue("1");
  await page.getByLabel("Import JSON").setInputFiles({
    name: "backup.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      preferences: { selectedTermCode: watch.termCode, autoRefreshSeats: false, backgroundRefreshEnabled: false },
      watchlist: [watch],
    })),
  });
  await expect(page.getByText("Imported your data.")).toBeVisible();
  await page.goto("/watchlist");
  await expect(page.getByRole("checkbox", { name: "Also alert when this browser is closed" })).toBeChecked();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => watchlist).toEqual([]);
  await expect(page.getByText(/Removed sections may still send alerts/)).toHaveCount(0);
});

for (const retry of ["online", "timer", "reload"]) {
  test(`last watch removal survives a failed sync and recovers on ${retry}`, async ({ page }) => {
    await page.clock.install();
    await installPushBrowser(page);
    let revision = 1;
    const attempts: number[] = [];
    const original = [{ ...watch, checkGeneration: 1, checkVersion: 1 }];
    await page.route("**/api/push/check", route =>
      route.fulfill({ json: { revision, watchlist: revision === 1 ? original : [], accepted: [] } }));
    await page.route("**/api/push/subscribe", route => {
      const edit = route.request().postDataJSON();
      expect(edit.watchlist).toEqual([]);
      attempts.push(edit.revision);
      if (attempts.length === 1) return route.fulfill({ status: 503 });
      revision = edit.revision;
      return route.fulfill({ json: { ok: true, watchlist: [] } });
    });
    await page.goto("/watchlist");
    await expect(page.getByRole("checkbox", { name: "Also alert when this browser is closed" })).toBeChecked();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    const pending = page.getByText(/Removed sections may still send alerts/);
    await expect.poll(() => attempts.length).toBe(1);
    await expect(pending).toBeVisible();
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
    expect(await stored()).toMatchObject({ watchlist: [], watchRevision: attempts[0], watchSyncPending: true });
    if (retry === "timer") await page.clock.fastForward(3_000);
    if (retry === "online") await page.evaluate(() => window.dispatchEvent(new Event("online")));
    if (retry === "reload") await page.reload();
    await expect.poll(() => attempts.length).toBe(2);
    await expect(pending).toHaveCount(0);
    expect(attempts).toEqual([revision, revision]);
    expect((await stored()).watchSyncPending).toBeFalsy();
    await page.clock.fastForward(120_000);
    expect(attempts).toHaveLength(2);
  });
}

for (const failure of ["read", "commit"]) {
  test(`a failed reconciliation ${failure} retries without repeating a competing push`, async ({ page }) => {
    await page.clock.install();
    await installPushBrowser(page);
    const initial = { ...watch, checkGeneration: 1, checkVersion: 1 };
    const pushed = { ...initial, checkVersion: 3, lastSeatsRemaining: 1, lastNotifiedAt: 42 };
    let competingPush = false;
    let checking = false;
    await page.route("**/api/push/check", route => {
      const { checks } = route.request().postDataJSON();
      if (checking && !competingPush && (failure === "read" || checks)) {
        competingPush = true;
        return failure === "read" ? route.abort("timedout") : route.fulfill({ status: 503 });
      }
      if (checks) {
        expect(checks[0]).toMatchObject({ checkVersion: 3, lastNotifiedAt: 42 });
        expect(checks[0].pendingDelivery).toBeUndefined();
      }
      const item = checks ? { ...pushed, checkVersion: 4 } : competingPush ? pushed : initial;
      return route.fulfill({ json: { revision: 1, watchlist: [item], accepted: checks ? ["202730|12345"] : [] } });
    });
    await page.route("**/api/banner/watch", route => route.fulfill({ json: { sections: [section] } }));
    await page.goto("/watchlist");
    await expect(page.getByRole("checkbox", { name: "Also alert when this browser is closed" })).toBeChecked();
    checking = true;
    await page.getByRole("button", { name: "Check now" }).click();
    const status = page.getByRole("status");
    await expect(status).toContainText("Could not confirm seat checks");
    expect(competingPush).toBe(true);
    await expect(page.getByText("Full", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("displays"))).toBeNull();
    await page.clock.fastForward(3_000);
    await expect(status).toHaveText("Checked. No new openings.");
    await expect(page.getByText("1 of 20 open")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("displays"))).toBeNull();
  });
}

const claimId = "202730|12345";
const claimToken = "12345678-1234-4567-8901-123456789012";

test("a lost commit response leaves delivery pending until the claim expires", async ({ page }) => {
  await page.clock.install();
  await installPushBrowser(page);
  const initial = { ...watch, checkGeneration: 1, checkVersion: 1 };
  const reserved = { ...initial, checkVersion: 2, lastSeatsRemaining: 1, pendingDelivery: "seats" };
  let submissions = 0;
  const receipts: unknown[] = [];
  await page.route("**/api/push/check", route => {
    const { checks, receipts: delivered } = route.request().postDataJSON();
    const reply = (item: unknown, accepted: string[] = [], tokens?: Record<string, string>) =>
      route.fulfill({ json: { revision: 1, watchlist: [item], accepted, tokens } });
    if (delivered) {
      receipts.push(...delivered);
      return reply({ ...reserved, checkVersion: 4, lastNotifiedAt: 4, pendingDelivery: undefined }, [claimId]);
    }
    if (!checks) return reply(submissions ? reserved : initial);
    if (++submissions === 1) return route.abort("timedout");
    expect(checks[0]).toMatchObject({ checkVersion: 2, pendingDelivery: "seats" });
    if (submissions === 2) return reply(reserved);
    return reply({ ...reserved, checkVersion: 3 }, [claimId], { [claimId]: claimToken });
  });
  await page.route("**/api/banner/watch", route => route.fulfill({ json: { sections: [section] } }));
  await page.goto("/watchlist");
  await expect(page.getByRole("checkbox", { name: "Also alert when this browser is closed" })).toBeChecked();
  await page.getByRole("button", { name: "Check now" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText("Could not confirm seat checks");
  await page.clock.fastForward(3_000);
  await expect(page.getByText("1 of 20 open")).toBeVisible();
  await expect(status).toContainText("Seat alert delivery is pending");
  await page.clock.fastForward(24_000);
  expect(submissions).toBe(2);
  expect(await page.evaluate(() => sessionStorage.getItem("displays"))).toBeNull();
  await page.clock.fastForward(7_000);
  await expect(status).toHaveText("1 seat alert.");
  await expect.poll(() => receipts).toEqual([{ id: claimId, token: claimToken, delivered: true }]);
  await page.clock.fastForward(120_000);
  expect(submissions).toBe(3);
  expect(await page.evaluate(() => sessionStorage.getItem("displays"))).toBe("1");
});

for (const visible of [false, true]) {
  test(`a timer with a rejecting worker ${visible ? "confirms visible in-app delivery" : "releases the failed push away from the watchlist"}`, async ({ page }) => {
    await page.clock.install();
    await installPushBrowser(page, { timer: true, rejectDisplay: true });
    // This is the pending state produced by a 503 in the route tests.
    const pending = { ...watch, checkGeneration: 1, checkVersion: 2, lastSeatsRemaining: 1, pendingDelivery: "seats" };
    const reserved = { ...pending, checkVersion: 3 };
    const receipts: unknown[] = [];
    await page.route("**/api/push/check", route => {
      const body = route.request().postDataJSON();
      if (body.receipts) {
        receipts.push(...body.receipts);
        const item = visible ? { ...reserved, checkVersion: 4, lastNotifiedAt: 4, pendingDelivery: undefined } : reserved;
        return route.fulfill({ json: { revision: 1, watchlist: [item], accepted: [claimId] } });
      }
      if (body.checks) {
        expect(body.checks[0].pendingDelivery).toBe("seats");
        expect(body.checks[0].lastNotifiedAt).toBeUndefined();
        return route.fulfill({ json: { revision: 1, watchlist: [reserved], accepted: [claimId], tokens: { [claimId]: claimToken } } });
      }
      return route.fulfill({ json: { revision: 1, watchlist: [pending], accepted: [] } });
    });
    await page.route("**/api/banner/watch", route => route.fulfill({ json: { sections: [section] } }));
    await page.goto(visible ? "/watchlist" : "/settings");
    if (visible) await expect(page.getByText("Full", { exact: true })).toBeVisible();
    else await expect(page.getByRole("spinbutton", { name: "Minutes between seat checks" })).toHaveValue("1");
    await page.clock.fastForward(60_000);
    await expect.poll(() => receipts).toEqual([{ id: claimId, token: claimToken, delivered: visible }]);
    expect(await page.evaluate(() => sessionStorage.getItem("displays"))).toBe("1");
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).watchlist[0]);
    if (visible) {
      await expect(page.getByRole("status")).toHaveText("1 seat alert.");
      await expect.poll(stored).toMatchObject({ lastNotifiedAt: 4, checkVersion: 4 });
    } else {
      expect(await stored()).toMatchObject({ pendingDelivery: "seats", checkVersion: 3 });
      expect((await stored()).lastNotifiedAt).toBeUndefined();
    }
  });
}

for (const remove of [false, true]) {
  test(`the winning tab delivers ${remove ? "nothing after removal" : "once after the losing tab saves its response first"}`, async ({ page, context }) => {
    const other = await context.newPage();
    const initial = { ...watch, checkGeneration: 1, checkVersion: 1 };
    const reserved = { ...initial, checkVersion: 2, lastSeatsRemaining: 1, pendingDelivery: "seats" };
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    let submissions = 0;
    let removed = false;
    const receipts: unknown[] = [];
    await context.route("**/api/push/subscribe", route => {
      removed = true;
      return route.fulfill({ json: { ok: true, watchlist: [] } });
    });
    await context.route("**/api/push/check", async route => {
      const body = route.request().postDataJSON();
      const reply = (watchlist: unknown[], accepted: string[] = [], tokens?: Record<string, string>) =>
        route.fulfill({ json: { revision: 1, watchlist, accepted, tokens } });
      if (body.receipts) {
        receipts.push(...body.receipts);
        return reply([{ ...reserved, checkVersion: 3, lastNotifiedAt: 3, pendingDelivery: undefined }], [claimId]);
      }
      if (!body.checks) return reply(removed ? [] : [submissions ? reserved : initial]);
      expect(body.checks[0].checkVersion).toBe(1);
      if (++submissions === 1) {
        await delay;
        return reply([reserved], [claimId], { [claimId]: claimToken });
      }
      return reply([reserved]);
    });
    let unlockBanner!: () => void;
    const bothChecking = new Promise<void>(resolve => { unlockBanner = resolve; });
    await page.route("**/api/banner/watch", async route => {
      await bothChecking;
      return route.fulfill({ json: { sections: [section] } });
    });
    await other.route("**/api/banner/watch", async route => {
      unlockBanner();
      await expect.poll(() => submissions).toBe(1);
      return route.fulfill({ json: { sections: [section] } });
    });
    for (const tab of [page, other]) {
      await installPushBrowser(tab);
      await tab.goto("/watchlist");
      await expect(tab.getByRole("checkbox", { name: "Also alert when this browser is closed" })).toBeChecked();
    }
    for (const tab of [page, other]) await tab.getByRole("button", { name: "Check now" }).click();
    await expect(other.getByText("1 of 20 open")).toBeVisible();
    await expect(other.getByRole("status")).toContainText("Seat alert delivery is pending");
    if (remove) {
      await other.getByRole("button", { name: "Remove", exact: true }).click();
      await expect.poll(() => removed).toBe(true);
    }
    release();
    await expect(page.getByRole("button", { name: "Check now" })).toBeEnabled();
    const displays = await Promise.all([page, other].map(tab => tab.evaluate(() => Number(sessionStorage.getItem("displays")))));
    expect(displays).toEqual([remove ? 0 : 1, 0]);
    expect(receipts).toEqual(remove ? [] : [{ id: claimId, token: claimToken, delivered: true }]);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).watchlist);
    if (remove) expect(saved).toEqual([]);
    else expect(saved).toMatchObject([{ checkVersion: 3, lastNotifiedAt: 3 }]);
  });
}
