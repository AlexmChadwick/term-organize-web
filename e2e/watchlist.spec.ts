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
          notificationsEnabled: true, backgroundRefreshEnabled: false,
        },
        watchlist: [watch, { ...watch, termCode: "202710" }],
      }));
      const registration = {
        active: {},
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
      window.Notification = class {
        static permission = "granted";
        onclick?: () => void;
        constructor() {
          sessionStorage.setItem("display", "fallback");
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
    await expect(status).toHaveText("1 seat alert. Could not check 202710. Try again later.");
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("display")))
      .toBe(worker === "unregistered" ? "fallback" : "worker");
    await check.click();
    await expect(status).toHaveText("Could not check 202710. Try again later.");
    expect(checks).toBe(2);
    if (worker === "unregistered") {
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
  const background = { ...watch, checkVersion: 2, lastCheckedAt: 2, lastNotifiedAt: 2, lastSeatsRemaining: 1 };
  await page.route("**/api/push/subscribe", route => {
    const [item] = route.request().postDataJSON().watchlist;
    return route.fulfill({ json: { ok: true, watchlist: [item.lastCheckedAt > 2 ? item : background] } });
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
