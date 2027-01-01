import { expect, test, type Page, type Route } from "@playwright/test";
import { mergeCatalog } from "../src/lib/banner";
import { newWatchItem } from "../src/lib/watchlist";

const term = { code: "202730", bannerDescription: "Spring 2027 Semester" };
const empty = mergeCatalog({ term, fresh: [] });
const catalog = mergeCatalog({
  term,
  fresh: [{
    subject: "CS", courseNumber: "1000", courseReferenceNumber: "12345",
    courseTitle: "Example course", sequenceNumber: "01", maximumEnrollment: 20, seatsAvailable: 4,
    meetingsFaculty: [{
      faculty: [{ displayName: "Example, Test" }],
      meetingTime: { building: "EX", room: "100", monday: true, beginTime: "0900", endTime: "1000" },
    }],
  }],
});
const terms = [{ code: term.code, name: "Spring 2027" }];

async function mockServices(page: Page) {
  await page.route("**/api/**", (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/banner/terms": return route.fulfill({ json: { terms } });
      case "/api/catalog/202730": return route.fulfill({ json: catalog });
      case "/api/catalog/202730/details": return route.fulfill({ json: { catalog, remaining: 0 } });
      case "/api/banner/course": return route.fulfill({ json: { sections: catalog.sections, coursePatch: catalog.courses[0] } });
      case "/api/push/vapid": return route.fulfill({ json: { configured: false } });
      default: return route.fulfill({ status: 503 });
    }
  });
}

// Painting results can precede the asynchronous IndexedDB commit.
async function waitForCachedTerm(page: Page) {
  await page.waitForFunction((code) => new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open("term-organize");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction("catalogs").objectStore("catalogs").getKey(code);
      read.onerror = () => reject(read.error);
      read.onsuccess = () => resolve(read.result === code);
      db.close();
    };
  }), term.code);
}

const pages = [
  ["/", "Build the term before Banner does it for you."],
  ["/search?q=CS", "Course search"],
  ["/schedule", "Schedule"],
  ["/rooms", "Free rooms"],
  ["/professors", "Professors"],
  ["/professor/Example%2C%20Test", "Test Example"],
  ["/course/202730/CS/1000", "Example course"],
  ["/section/202730/12345", /CS 1000/],
  ["/degree", "Degree plan"],
  ["/watchlist", "Seat alerts"],
  ["/settings", "Settings"],
  ["/legal", "About Term Organize"],
  ["/license", "GNU Affero General Public License"],
  ["/no-such-page", "That page is not in the catalog."],
] as const;

test.describe("page recovery", () => {
  // Keep worker interception out of request mocks. Test real worker navigation separately.
  test.use({ serviceWorkers: "block" });

  for (const [path, heading] of pages) {
    test(`slow, empty, Banner outage and offline recovery on ${path}`, async ({ page, context }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.clock.install();
      await mockServices(page);
      let state = "slow";
      const stalled: Route[] = [];
      await page.route("**/api/catalog/202730", (route) => {
        if (state === "slow") {
          stalled.push(route);
          return;
        }
        if (state === "empty") return route.fulfill({ json: empty });
        if (state === "outage") return route.fulfill({ status: route.request().method() === "GET" ? 404 : 503 });
        return route.fallback();
      });

      await page.goto(path);
      const main = page.getByRole("main");
      const retry = main.getByRole("button", { name: "Retry catalog" });
      await expect.poll(() => stalled.length).toBeGreaterThan(0);
      await page.clock.fastForward(4500);
      await expect(main.getByRole("status").filter({ hasText: "taking longer" })).toBeVisible();
      state = "empty";
      await retry.press("Enter");
      await expect(main.getByRole("alert")).toContainText("catalog is empty");
      await expect(retry).toBeFocused();
      state = "outage";
      await retry.click();
      await expect(main.getByRole("alert")).toContainText("Banner");
      state = "ready";
      await retry.click();
      await expect(main.getByRole("alert")).toHaveCount(0);
      await expect(page.getByText(/courses in this snapshot/)).toBeVisible();
      await expect(main.getByRole("heading", { name: heading, exact: true })).toBeVisible();

      // Late responses from a cancelled load must not replace the successful retry.
      for (const route of stalled) await route.fulfill({ json: empty });
      await context.setOffline(true);
      await expect(main.getByRole("alert")).toContainText("offline");
      await expect(main.getByRole("button", { name: "Retry connection" })).toBeVisible();
      await expect(main.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await context.setOffline(false);
      await expect(main.getByRole("alert")).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
});

test("an offline document navigation has a standalone retry at the original URL", async ({ page, context }) => {
  await mockServices(page);
  await page.goto("/");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.goto("/search?q=CS");
  await expect(page.getByRole("alert")).toContainText("offline");
  await expect(page.getByText(/Unofficial.*Northeastern University or Sandbox/)).toBeVisible();
  await context.setOffline(false);
  await page.getByRole("button", { name: "Retry page" }).click();
  await expect(page).toHaveURL(/\/search\?q=CS$/);
  await expect(page.getByRole("grid", { name: "Search results" })).toBeVisible();
});

test.describe("individual requests", () => {
  test.use({ serviceWorkers: "block" });
  test.beforeEach(async ({ page }) => mockServices(page));

  test("Retry page resets the error boundary after a render failure", async ({ page }) => {
    await page.goto("/rooms");
    const search = page.getByRole("textbox", { name: "Building or room" });
    await expect(search).toBeVisible();
    // Fail the campus clock on the next render, including React's automatic retries.
    const restore = await page.evaluateHandle(() => {
      const format = Intl.DateTimeFormat.prototype.formatToParts;
      Intl.DateTimeFormat.prototype.formatToParts = () => { throw new RangeError("Clock unavailable"); };
      return () => { Intl.DateTimeFormat.prototype.formatToParts = format; };
    });
    await search.fill("EX");
    await expect(page.getByRole("heading", { name: "This page hit a problem" })).toBeVisible();
    await restore.evaluate((restoreClock) => restoreClock());
    await page.getByRole("button", { name: "Retry page" }).press("Enter");
    await expect(search).toBeVisible();
    await expect(search).toHaveValue("");
  });

  test("a linked subject survives a reload while the catalog is still loading", async ({ page }) => {
    const first = Promise.withResolvers<Route>();
    await page.route("**/api/catalog/202730", (route) => first.resolve(route), { times: 1 });
    await page.goto("/search?q=CS");
    await first.promise;
    await expect(page.getByRole("textbox", { name: "Search" })).toHaveValue("CS");
    expect(new URL(page.url()).searchParams.get("q")).toBe("CS");
    await page.reload();
    await expect(page.getByRole("row", { name: /CS 1000/ })).toBeVisible();
    await page.getByRole("textbox", { name: "Search" }).fill("local draft");
    await expect(page).toHaveURL(/\/search$/);
  });

  test("cached search stays usable when a refresh fails or returns an empty catalog", async ({ page }) => {
    const row = page.getByRole("row", { name: /CS 1000/ });
    await page.goto("/search?q=CS");
    await expect(row).toBeVisible();
    await waitForCachedTerm(page);
    let response = "abort";
    const pending = Promise.withResolvers<Route>();
    await page.route("**/api/catalog/202730", (route) => {
      if (response === "abort") return route.abort("internetdisconnected");
      if (response === "pending") return pending.resolve(route);
      return route.fallback();
    });
    await page.reload();
    const warning = page.getByRole("alert").filter({ hasText: /last available snapshot/ });
    await expect(warning).toContainText("Could not load");
    await expect(row).toBeVisible();
    response = "pending";
    const retry = page.getByRole("button", { name: "Retry catalog" });
    await retry.press("Enter");
    const request = await pending.promise;
    await expect(retry).toBeFocused();
    await expect(retry).toBeDisabled();
    await expect(retry).toHaveCSS("opacity", "0.5");
    await expect(retry).toHaveCSS("cursor", "not-allowed");
    await request.fulfill({ json: empty });
    await expect(warning).toContainText("empty");
    await expect(retry).toBeFocused();
    await expect(retry).toBeEnabled();
    await expect(retry).toHaveCSS("opacity", "1");
    await expect(retry).toHaveCSS("cursor", "pointer");
    await expect(row).toBeVisible();
    response = "ok";
    await page.getByRole("button", { name: "Retry catalog" }).click();
    await expect(warning).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect(page).toHaveURL(/q=CS$/);
  });

  test("details show progress and only warn when one batch stalls", async ({ page }) => {
    await page.clock.install();
    const batches: Route[] = [];
    await page.route("**/api/catalog/202730/details", (route) => { batches.push(route); });
    await page.goto("/search?q=CS");
    const progress = page.getByRole("status").filter({ hasText: "descriptions and restrictions" });
    await expect(progress).toBeVisible();
    for (const [index, remaining] of [2, 1].entries()) {
      await expect.poll(() => batches.length).toBe(index + 1);
      await page.clock.fastForward(2500);
      await expect(progress).not.toContainText("taking longer");
      await batches[index].fulfill({ json: { catalog, remaining } });
      await expect(progress).toContainText(`${remaining} left`);
    }
    await expect.poll(() => batches.length).toBe(3);
    await page.clock.fastForward(4500);
    await expect(progress).toContainText("taking longer");
    await expect(page.getByRole("button", { name: "Retry catalog" })).toBeVisible();
    await batches[2].fulfill({ json: { catalog, remaining: 0 } });
    await expect(progress).toHaveCount(0);
    await expect(page.getByRole("row", { name: /CS 1000/ })).toBeVisible();
  });

  test("background details stay off the legal and license pages", async ({ page }) => {
    await page.clock.install();
    for (const path of ["/legal", "/license"]) {
      const batch = Promise.withResolvers<Route>();
      await page.route("**/api/catalog/202730/details", (route) => batch.resolve(route), { times: 1 });
      await page.goto(path);
      const pending = await batch.promise;
      await page.clock.fastForward(4500);
      await expect(page.getByText(/Loading course descriptions and restrictions/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Retry catalog" })).toHaveCount(0);
      await pending.fulfill({ json: { catalog, remaining: 0 } });
    }
  });

  for (const failure of ["HTTP 502", "network error", "stalled progress"]) {
    test(`schedule shows and retries a details failure after ${failure}`, async ({ page }) => {
      const details = "**/api/catalog/202730/details";
      await page.route(details, (route) => {
        if (failure === "HTTP 502") return route.fulfill({ status: 502 });
        if (failure === "network error") return route.abort();
        return route.fulfill({ json: { catalog, remaining: 1 } });
      }, { times: failure === "stalled progress" ? 2 : 1 });
      await page.goto("/schedule");
      const warning = page.getByRole("alert").filter({ hasText: "descriptions and restrictions" });
      await expect(warning).toContainText("last available snapshot");
      const retry = page.getByRole("button", { name: "Retry catalog" });
      await expect(retry).toBeVisible();
      const refreshed = page.waitForResponse(details);
      await retry.click();
      expect((await refreshed).ok()).toBe(true);
      await expect(warning).toHaveCount(0);
      await expect(retry).toHaveCount(0);
    });
  }

  test("a cached term needs no build or details requests when the server has no matching snapshot", async ({ page }) => {
    const row = page.getByRole("row", { name: /CS 1000/ });
    await page.goto("/search?q=CS");
    await expect(row).toBeVisible();
    await waitForCachedTerm(page);
    const calls: string[] = [];
    const older = { ...catalog, sectionsUpdatedAt: 1, courses: [{ ...catalog.courses[0], title: "Older title" }] };
    for (const source of ["missing", "older", "older details"]) {
      calls.length = 0;
      await page.route("**/api/catalog/**", (route) => {
        const details = route.request().url().endsWith("/details");
        calls.push(details ? "details" : route.request().method());
        if (details) return route.fulfill({ json: { catalog: older, remaining: 1 } });
        if (source === "missing") return route.fulfill({ status: 404 });
        return route.fulfill({ json: source === "older" ? older : catalog });
      });
      await page.reload();
      await expect(row).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(calls).toEqual(source === "older details" ? ["GET", "details"] : ["GET"]);
      await expect(row).toContainText("Example course");
      await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
      await expect(page.getByText(/Loading course descriptions and restrictions/)).toHaveCount(0);
    }
  });

  test("an HTTP 200 term-list outage and failed details can be retried independently", async ({ page }) => {
    let failing = true;
    await page.route("**/api/banner/terms", (route) => failing
      ? route.fulfill({ json: { terms: [], error: "down" } })
      : route.fulfill({ json: { terms: [...terms, { code: "202810", name: "Fall 2027" }] } }));
    await page.route("**/api/catalog/202730/details", (route) => failing ? route.abort() : route.fallback());
    await page.goto("/search?q=CS");
    await expect(page.getByRole("alert").filter({ hasText: "term list" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "descriptions" })).toBeVisible();
    await expect(page.getByRole("row", { name: /CS 1000/ })).toBeVisible();
    failing = false;
    await page.getByRole("button", { name: "Retry term list" }).click();
    await expect(page.getByRole("combobox", { name: "Term" })).toContainText("Fall 2027");
    await page.getByRole("button", { name: "Retry catalog" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });

  test("settings retries an explicit rebuild and keeps data export accessible", async ({ page }) => {
    const bodies: unknown[] = [];
    await page.route("**/api/catalog/202730", (route) => {
      if (route.request().method() === "GET") return route.fallback();
      bodies.push(route.request().postDataJSON());
      return bodies.length === 1 ? route.fulfill({ status: 502 }) : route.fulfill({ json: catalog });
    });
    await page.goto("/settings");
    await expect(page.getByText(/courses in this snapshot/)).toBeVisible();
    await page.getByRole("button", { name: /Rebuild this term/ }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Banner" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Export JSON" })).toBeEnabled();
    await page.getByRole("button", { name: "Retry catalog" }).click();
    await expect.poll(() => bodies).toEqual([{ refreshDetails: true }, { refreshDetails: true }]);
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });

  test("failed live checks preserve sections but an empty answer clears unconfirmed CRNs", async ({ page }) => {
    let state = "failed";
    await page.route("**/api/banner/course?*", (route) => {
      if (state === "failed") return route.fulfill({ status: 503 });
      if (state === "empty") return route.fulfill({ json: { sections: [] } });
      return route.fallback();
    });
    await page.goto("/course/202730/CS/1000");
    const alert = page.getByRole("main").getByRole("alert");
    const refresh = page.getByRole("button", { name: "Refresh seats" });
    await expect(alert).toContainText("Showing the snapshot");
    const crn = page.getByRole("link", { name: "12345" });
    await expect(crn).toBeVisible();
    state = "empty";
    await refresh.click();
    await expect(page.getByRole("status").filter({ hasText: "Banner currently lists no sections" })).toContainText("unconfirmed");
    await expect(alert).toHaveCount(0);
    await expect(crn).toHaveCount(0);
    await expect(page.getByRole("grid", { name: "Sections" })).toHaveCount(0);
    state = "ok";
    await refresh.click();
    await expect(page.getByRole("status").filter({ hasText: "Seats refreshed" })).toBeVisible();
    await expect(crn).toBeVisible();
  });

  test("a course absent from the term can have no live sections without a seat error", async ({ page }) => {
    await page.route("**/api/banner/course?*", (route) => route.fulfill({ json: { sections: [] } }));
    await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: {
      courses: [{ id: "CS 2000", kind: "found", info: { title: "Other course", isRetired: false } }],
    } }));
    await page.goto("/course/202730/CS/2000");
    await expect(page.getByText("Not offered in Spring 2027")).toBeVisible();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Retry seats" })).toHaveCount(0);
  });

  test("seat checks recover from Banner errors without losing watches", async ({ page }) => {
    let failing = true;
    await page.route("**/api/banner/watch", (route) => failing
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: { sections: catalog.sections } }));
    await page.goto("/section/202730/12345");
    await page.getByRole("button", { name: "Watch seats" }).click();
    await page.goto("/watchlist");
    await page.getByRole("button", { name: "Check now" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "last known counts" })).toBeVisible();
    await expect(page.getByRole("link", { name: /CRN 12345/ })).toBeVisible();
    failing = false;
    await page.getByRole("button", { name: "Retry seat check" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Checked." })).toBeVisible();
  });

  test("a missing watch and a new opening in the next batch are both reported", async ({ page }) => {
    const sections = Array.from({ length: 41 }, (_, i) => ({
      ...catalog.sections[0], crn: String(10000 + i), number: String(1000 + i),
    }));
    const watches = sections.map((section) => newWatchItem(section, term.code, 1));
    watches[40].lastSeatsRemaining = 0;
    await page.addInitScript((watchlist) => {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({ watchlist }));
    }, watches);
    let missing = true;
    const batches: number[] = [];
    await page.route("**/api/banner/watch", (route) => {
      const { courses } = route.request().postDataJSON() as { courses: { number: string }[] };
      batches.push(courses.length);
      const numbers = new Set(courses.slice(0, 40).map((key) => key.number));
      const live = sections.filter((section, i) => numbers.has(section.number) && (!missing || i !== 0));
      return route.fulfill({ json: { sections: live } });
    });
    await page.goto("/watchlist");
    const check = page.getByRole("button", { name: "Check now" });
    await check.click();
    await expect(page.getByRole("status").filter({ hasText: "1 seat alert." })).toContainText("1 watched section is no longer listed");
    expect(batches).toEqual([40, 1]);
    const removed = page.getByRole("listitem").filter({ hasText: "CRN 10000" });
    await expect(removed).toContainText("No longer listed");
    await expect(removed).not.toContainText("4 of 20 open");
    await expect(page.getByRole("listitem").filter({ hasText: "CRN 10040" })).toContainText("4 of 20 open");
    await expect(page.getByRole("button", { name: "Retry seat check" })).toHaveCount(0);
    missing = false;
    await check.click();
    await expect(page.getByRole("status").filter({ hasText: "No new openings" })).toBeVisible();
    await expect(removed).toContainText("4 of 20 open");
    await expect(removed).not.toContainText("No longer listed");
  });

  test("a browser notification failure keeps the seat alert count without retrying the check", async ({ page }) => {
    const item = newWatchItem(catalog.sections[0], term.code, 1);
    await page.addInitScript((watch) => {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({
        preferences: { notificationsEnabled: true }, watchlist: [{ ...watch, lastSeatsRemaining: 0 }],
      }));
      Object.defineProperty(window, "Notification", { value: class {
        static permission = "granted";
        constructor() { throw new Error("Notifications unavailable"); }
      } });
    }, item);
    await page.route("**/api/banner/watch", (route) => route.fulfill({ json: { sections: catalog.sections } }));
    await page.goto("/watchlist");
    await page.getByRole("button", { name: "Check now" }).click();
    await expect(page.getByRole("status").filter({ hasText: "1 seat alert." })).toContainText("couldn't show a notification");
    await expect(page.getByRole("button", { name: "Retry seat check" })).toHaveCount(0);
  });

  test("Schedule keeps keyboard focus through a second details failure", async ({ page }) => {
    const details = "**/api/catalog/202730/details";
    const second = Promise.withResolvers<Route>();
    await page.route(details, (route) => second.resolve(route), { times: 1 });
    await page.route(details, (route) => route.fulfill({ status: 502 }), { times: 1 });
    await page.goto("/schedule");
    const warning = page.getByRole("alert").filter({ hasText: "descriptions and restrictions" });
    await expect(warning).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry catalog" });
    await retry.press("Enter");
    const pending = await second.promise;
    await expect(page.getByRole("status").filter({ hasText: "descriptions and restrictions" })).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(retry).toBeDisabled();
    await pending.fulfill({ status: 502 });
    await expect(warning).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(retry).toBeEnabled();
    await retry.press("Enter");
    await expect(retry).toHaveCount(0);
  });

  test("a seat check skips a new section of a checked course after client navigation", async ({ page }) => {
    const watched = ["11111", "22222"].map((crn, i) => ({
      ...catalog.sections[0], crn, number: i === 0 ? "2000" : "1000", seatsRemaining: 0,
    }));
    await page.addInitScript((watchlist) => {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({ watchlist }));
    }, watched.map((section) => newWatchItem(section, term.code, 1)));
    const pending = Promise.withResolvers<Route>();
    await page.route("**/api/banner/watch", (route) => pending.resolve(route));
    await page.goto("/watchlist");
    await page.getByRole("button", { name: "Check now" }).click();
    const response = await pending.promise;
    expect(response.request().postDataJSON().courses).toEqual(watched.map(({ subject, number }) => ({ subject, number })));
    await page.getByRole("listitem").filter({ hasText: "11111" }).getByRole("button", { name: "Remove" }).click();
    await page.getByRole("navigation").getByRole("link", { name: "Search" }).click();
    await page.getByRole("textbox", { name: "Search" }).fill("12345");
    await expect(page).toHaveURL(/q=12345$/);
    await page.getByRole("link", { name: /CRN match.*12345/ }).click();
    await page.getByRole("button", { name: "Watch seats" }).click();
    const watches = () => page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).watchlist);
    const [added] = await watches();
    expect(added.crn).toBe("12345");
    expect(added.courseKey).toEqual({ subject: "CS", number: watched[1].number });
    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=12345$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/watchlist$/);
    const status = page.getByRole("status", { name: "Seat check" });
    await expect(status).toContainText("Checking watched seats");
    await response.fulfill({ json: { sections: watched.map((section) => ({ ...section, seatsRemaining: 3 })) } });
    await expect(status).toHaveText("1 seat alert.");
    await expect.poll(watches).toEqual([added, expect.objectContaining({ crn: "22222", lastSeatsRemaining: 3 })]);
  });

  test("a failed NUpath retry keeps the warning until codes update the audit", async ({ page }) => {
    await page.route("**/api/catalog-site?*", (route) => {
      const url = new URL(route.request().url()).searchParams.get("url")!;
      const body = url.includes("azindex") ? '<a href="/undergraduate/example/">Example, BS</a>' : `
        <h2>NUpath Requirements</h2><p>Complete the NUpath requirements.</p>
        <h2>Major Requirements</h2>
        <table class="sc_courselist"><tbody><tr><td class="codecol">CS 3000</td>
          <td>Example course</td><td class="hourscol">4</td></tr></tbody></table>`;
      return route.fulfill({ contentType: "text/plain", body });
    });
    const attempts: Route[] = [];
    await page.route("**/api/banner/course-info", (route) => { attempts.push(route); });
    await page.goto("/degree");
    await page.getByRole("button", { name: "New plan" }).click();
    await page.getByPlaceholder("CS 2500").fill("CS 3000");
    await page.getByRole("button", { name: "Add completed" }).click();
    await page.getByRole("button", { name: "Load programs" }).click();
    await page.getByRole("button", { name: "Example, BS" }).click();
    const id = "CS 3000";
    const courses = [{ id, kind: "found", info: { title: "Algorithms", prerequisites: null } }];
    await expect.poll(() => attempts.length).toBe(1);
    await attempts[0].fulfill({ json: { courses, attributes: [{ id, type: "failed" }] } });
    const warning = page.getByRole("alert").filter({ hasText: "degree requirements may be incomplete" });
    const retry = page.getByRole("button", { name: "Retry plan courses" });
    await expect(warning).toBeVisible();
    await retry.click();
    await expect.poll(() => attempts.length).toBe(2);
    await attempts[1].fulfill({ status: 502 });
    await expect(warning).toBeVisible();
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect.poll(() => attempts.length).toBe(3);
    await expect(retry).toBeDisabled();
    await attempts[2].fulfill({ json: { courses, attributes: [{ id, type: "found", codes: ["AD"] }] } });
    await expect(page.getByRole("listitem").filter({ hasText: "NUpath requirements" })).toContainText("1 of 13 met");
    await expect(retry).toHaveCount(0);
  });

  test("a failed second offering lookup can be retried to recompute semester swaps", async ({ page }) => {
    const later = ["CS 2001", "CS 2002", "CS 2003", "CS 2004", "CS 2005"];
    const requests: string[][] = [];
    await page.route("**/api/banner/course-info", (route) => {
      const ids = ["CS 4000", ...later];
      return route.fulfill({ json: {
        courses: ids.map((id) => ({ id, kind: "found", info: { prerequisites: null } })),
        attributes: ids.map((id) => ({ id, type: "notFound" })),
      } });
    });
    await page.route("**/api/banner/offerings", (route) => {
      const { keys } = route.request().postDataJSON();
      requests.push(keys);
      if (requests.length === 2) return route.fulfill({ status: 502 });
      return route.fulfill({ json: {
        checkedTerms: ["202710", "202630"], checkedKeys: keys,
        offered: keys.length === 1 ? { "CS 4000": ["202710"] } : { "CS 2003": ["202630"] },
      } });
    });
    await page.goto("/degree");
    await expect(page.getByText(/courses in this snapshot/)).toBeVisible();
    await page.getByLabel("Import PDF or text").setInputFiles({
      name: "swap.txt", mimeType: "text/plain",
      buffer: Buffer.from(["Plan Name: Swap", "Spring 2027 (4 Hours)", "CS 4000 (4 Hours) Advanced",
        "Fall 2027 (20 Hours)", ...later.map((code) => `${code} (4 Hours) Elective`)].join("\n")),
    });
    const moves = page.getByRole("region", { name: "Rearrange your degree plan" });
    await expect.poll(() => requests).toEqual([["CS 4000"], later]);
    await expect(moves.getByRole("alert")).toContainText("Suggestions may be incomplete");
    await moves.getByRole("button", { name: "Retry offering history" }).click();
    await expect(moves.locator("strong")).toHaveText(["Move CS 4000 to Fall 2027 and CS 2003 to Spring 2027"]);
    await expect(moves.getByRole("button", { name: "Retry offering history" })).toHaveCount(0);
    expect(requests).toEqual([["CS 4000"], later, later]);
  });

  test("a missing universitywide page still saves the program and displays its requirements", async ({ page }) => {
    let minimumsRequested = false;
    await page.route("**/api/catalog-site?*", (route) => {
      const url = new URL(route.request().url()).searchParams.get("url")!;
      if (url.includes("universitywide-requirements")) {
        minimumsRequested = true;
        return route.fulfill({ status: 404 });
      }
      const body = url.includes("azindex") ? '<a href="/undergraduate/example/">Example, BS</a>' : `
        <a href="/undergraduate/universitywide-requirements/">Minimums</a>
        <h2>Major Requirements</h2>
        <table class="sc_courselist"><tbody><tr><td class="codecol">CS 1000</td>
          <td>Example course</td><td class="hourscol">4</td></tr></tbody></table>`;
      return route.fulfill({ contentType: "text/html", body });
    });
    await page.goto("/degree");
    await page.getByRole("button", { name: "New plan" }).click();
    await page.getByRole("button", { name: "Load programs" }).click();
    await page.getByRole("button", { name: "Example, BS" }).click();
    await expect(page.locator("li").filter({ hasText: "CS 1000" }).first()).toBeVisible();
    expect(minimumsRequested).toBe(true);
    await expect(page.getByRole("button", { name: "Retry academic catalog" })).toHaveCount(0);
    const stored = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
    expect(JSON.parse(stored!).degreePlans).toMatchObject([{ catalogProgramTitle: "Example, BS" }]);
  });

  test("empty programs, a slow reply and a failed retry leave the draft editable", async ({ page }) => {
    let state = "empty";
    await page.clock.install();
    await page.route("**/api/catalog-site?*", (route) => {
      if (state === "slow") return;
      if (state === "failed") return route.fulfill({ status: 503 });
      return route.fulfill({ contentType: "text/html", body: state === "empty" ? "" :
        '<a href="/undergraduate/example/">Example, BS</a>' });
    });
    await page.goto("/degree");
    await page.getByRole("button", { name: "New plan" }).click();
    await page.getByRole("button", { name: "Load programs" }).click();
    const retry = page.getByRole("button", { name: "Retry academic catalog" });
    await expect(page.getByRole("alert").filter({ hasText: "no programs" })).toBeVisible();
    state = "slow";
    await retry.click();
    await expect(page.getByRole("status").filter({ hasText: "Loading programs" })).toBeVisible();
    await page.getByLabel("Plan name").fill("Local draft");
    await page.clock.fastForward(4500);
    state = "failed";
    await retry.click();
    await expect(page.getByRole("alert").filter({ hasText: "couldn't load programs" })).toBeVisible();
    state = "ok";
    await retry.click();
    await expect(page.getByRole("button", { name: "Example, BS" })).toBeVisible();
    await expect(page.getByLabel("Plan name")).toHaveValue("Local draft");
  });
});
