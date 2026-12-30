import { expect, test, type Page } from "@playwright/test";
import type { TermCatalog } from "../src/lib/models";
import { section } from "../src/lib/schedule/swift-fixtures";
import { emptyPlanFilters, emptyUserData, type SchedulePlan } from "../src/lib/user";

// Use the weekly times and section links in the two shipped snapshots.
function plan(termCode: string, name: string, choices: [string, string][]): SchedulePlan {
  return {
    id: termCode, name, termCode, isPrimary: true, createdAt: 1, updatedAt: 1,
    filters: emptyPlanFilters(), favoriteCombinations: [], manualPinsMigrated: true,
    selectedCRNs: choices.map(([, crn]) => crn),
    courses: choices.map(([number, pinnedCRN], colorIndex) => ({
      key: { subject: "CS", number }, pinnedCRN, colorIndex, isRequired: true, excludedCRNs: [],
    })),
  };
}

async function startOnMonday(page: Page, { selectedTerm = "202730", fall = { code: "202710", name: "Fall 2026" } } = {}) {
  const user = emptyUserData();
  user.preferences.selectedTermCode = selectedTerm;
  user.preferences.hasCompletedOnboarding = true;
  user.plans = [
    plan("202730", "Spring week", [["3000", "31308"]]),
    plan(fall.code, "Fall week", [["3200", "13193"], ["3000", "12726"]]),
  ];
  await page.addInitScript((saved) => {
    if (!localStorage.getItem("term-organize.user.v1")) localStorage.setItem("term-organize.user.v1", saved);
  }, JSON.stringify(user));
  await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [fall] } }));
  await page.route("**/api/catalog/*/details", (route) => route.fulfill({ json: {} }));
  await page.clock.install({ time: new Date("2026-09-14T14:18:00Z") });
  await page.clock.pauseAt(new Date("2026-09-14T14:19:00Z"));
  await page.goto("/");
  return page.getByRole("region", { name: "Class agenda" });
}

test("the active agenda follows class boundaries and campus midnight while browsing another term", async ({ page }) => {
  const agenda = await startOnMonday(page);
  const term = page.getByRole("combobox", { name: "Term", exact: true });
  await expect(agenda).toContainText("Fall week · Fall 2026");
  await expect(agenda.getByRole("status")).toContainText("Today · Eastern time");
  const links = agenda.getByRole("link");
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute("href", "/section/202710/12726");
  await expect(links.first()).toContainText("In class");
  await expect(links.first()).toContainText("CG 097");
  await expect(links.last()).toContainText("11:45 AM to 1:25 PM");
  await expect(term).toHaveValue("202730");

  await page.clock.fastForward(60_000);
  await expect(links.first()).toContainText("Ended");
  await expect(links.last()).toContainText("Up next");
  const upcoming = agenda.getByRole("button", { name: "Up next" });
  await upcoming.click();
  await expect(upcoming).toHaveAttribute("aria-pressed", "true");
  await expect(links).toHaveCount(3);
  await expect(links.first()).toHaveAttribute("href", "/section/202710/13193");
  await expect(links.nth(1)).toContainText("Wednesday, Sep 16");
  await agenda.getByRole("button", { name: "Full day" }).click();

  await page.clock.fastForward(85 * 60_000);
  await expect(links.last()).toContainText("In class");
  await page.clock.fastForward(100 * 60_000);
  await expect(agenda.getByRole("status")).toContainText("Wednesday, Sep 16");
  await expect(links).toHaveCount(1);
  await upcoming.click();
  await expect(agenda.getByRole("status").locator(".sr-only")).toContainText("Wednesday, Sep 16 · CS 3000 · Up next at 9:15 AM");
  await agenda.getByRole("button", { name: "Full day" }).click();
  await page.clock.fastForward((10 * 60 + 35) * 60_000);
  await expect(agenda.getByRole("status")).toContainText("Tomorrow");
  await expect(term).toHaveValue("202730");
  await page.clock.resume();
  await links.first().click();
  await expect(page).toHaveURL(/\/section\/202710\/12726$/);
  await expect(page.getByRole("heading", { name: /CS 3000/ })).toBeVisible();
  await expect(term).toHaveValue("202710");
});

test("a cached background room appears before refresh and the newer room survives a failed request", async ({ page }) => {
  function snapshot(room: string, sectionsUpdatedAt: number): TermCatalog {
    const lecture = section("12726", "CS", "3000", [1], 10, 11);
    lecture.meetings[0].room = room;
    return {
      version: 1, term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
      generatedAt: sectionsUpdatedAt, sectionsUpdatedAt, sections: [lecture],
      courses: [], subjects: [], attributes: [], campuses: [],
    };
  }

  const url = "**/api/catalog/202710";
  await page.route(url, (route) => route.fulfill({ json: snapshot("210", 1) }), { times: 1 });
  const agenda = await startOnMonday(page);
  const lecture = agenda.getByRole("link");
  await expect(lecture).toContainText("WVH 210");

  const refresh = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await refresh.promise;
    await route.fulfill({ json: snapshot("312", 2) });
  }, { times: 1 });
  await page.reload();
  await expect(lecture).toContainText("WVH 210");
  refresh.resolve();
  await expect(lecture).toContainText("WVH 312");

  await page.route(url, (route) => route.fulfill({ status: 503, json: {} }));
  const failed = page.waitForResponse(url);
  await page.reload();
  expect((await failed).status()).toBe(503);
  await expect(lecture).toContainText("WVH 312");
  await expect(page.getByRole("combobox", { name: "Term", exact: true })).toHaveValue("202730");
});

test("a missing background catalog offers the active schedule without changing the picker on its own", async ({ page }) => {
  await page.route("**/api/catalog/202710", (route) => route.fulfill({ status: 404, json: {} }), { times: 1 });
  const agenda = await startOnMonday(page);
  await expect(agenda.getByRole("status")).toHaveText("Could not load this term. Open the schedule to load its catalog.");
  await expect(agenda.getByRole("link")).toHaveCount(0);
  const term = page.getByRole("combobox", { name: "Term", exact: true });
  await expect(term).toHaveValue("202730");
  await page.clock.resume();
  await agenda.getByRole("button", { name: "Open Fall 2026 schedule" }).click();
  await expect(page).toHaveURL(/\/schedule$/);
  await expect(term).toHaveValue("202710");
  await expect(page.getByRole("combobox", { name: "Section" }).first()).toHaveValue("13193");
});

test("the selected term can retry a failed catalog request on Home", async ({ page }) => {
  const url = "**/api/catalog/202710";
  await page.route(url, (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  const agenda = await startOnMonday(page, { selectedTerm: "202710" });
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toContainText("The catalog did not load");
  await expect(agenda.getByRole("status")).toHaveText("Could not load this term.");
  const retry = page.waitForRequest(url);
  await agenda.getByRole("button", { name: "Retry catalog" }).click();
  expect((await retry).method()).toBe("GET");
  await expect(agenda.getByRole("link").first()).toContainText("CG 097");
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Term", exact: true })).toHaveValue("202710");
  await expect(page).toHaveURL("/");
});

test("a missing CPS catalog keeps the term name from the picker", async ({ page }) => {
  const fall = { code: "202714", name: "Fall 2026 · CPS Semester" };
  await page.route("**/api/catalog/202714", (route) => route.fulfill({ status: 404, json: {} }));
  const agenda = await startOnMonday(page, { fall });
  await expect(agenda.getByRole("status")).toContainText("Open the schedule");
  await expect(agenda).toContainText(`Fall week · ${fall.name}`);
  await expect(agenda.getByRole("button", { name: `Open ${fall.name} schedule` })).toBeVisible();
});
