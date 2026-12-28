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
