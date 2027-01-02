import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { CourseKey, TermCatalog } from "../src/lib/models";
import { expect, test, type Page } from "@playwright/test";
import type { DegreePlanTerm } from "../src/lib/requirements";

const storage = "term-organize.user.v1";
const fall = ["202710", "202610"];
const spring = ["202730", "202630"];
const both = [...spring, ...fall];

function semester(season: DegreePlanTerm["season"], year: number, codes: string[]): DegreePlanTerm {
  const id = `${season}-${year}`;
  return {
    id, season, year,
    courses: codes.map((label, index) => {
      const [subject, number] = label.split(" ");
      return { id: `${id}-${index}`, label, title: label, key: { subject, number }, credits: 4 };
    }),
  };
}

function catalog(code: string, codes: string[]) {
  const courses = codes.map((title) => {
    const [subject, number] = title.split(" ");
    return { subject, number, title, description: "", attributes: [], postreqs: [], minCredits: 4, maxCredits: 4, detailsLoaded: true };
  });
  const sections = courses.map((course, i) => ({
    ...course, crn: String(10000 + i), sectionNumber: "01", classType: "Lecture", campus: "Boston", instructors: [],
    meetings: [{ kind: "Class", days: 2, start: 600, end: 660 }], crossListCRNs: [], restrictions: [],
    seatCapacity: 10, seatsRemaining: 5, enrollment: 5,
  }));
  return { version: 1, term: { code, bannerDescription: code }, courses, sections, subjects: [], attributes: [], campuses: [] };
}

async function setup(page: Page, terms: DegreePlanTerm[], offered: Record<string, string[]>, start?: Date) {
  if (start) await page.clock.install({ time: start });
  else await page.clock.setFixedTime(new Date("2026-12-29T15:00:00Z"));
  await page.addInitScript(({ storage, terms }) => {
    if (!localStorage.getItem(storage)) localStorage.setItem(storage, JSON.stringify({
      version: 1, preferences: { selectedTermCode: "202730" },
      degreePlans: [{ id: "plan", name: "Plan", isPrimary: true, terms, completed: [], substitutions: [], courseEquivalences: [] }],
    }));
  }, { storage, terms });
  await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
  await page.route("**/api/catalog/*", (route) => {
    const code = route.request().url().split("/").pop()!;
    return code === "202730" ? route.fulfill({ json: catalog(code, ["CS 1000"]) }) : route.fulfill({ status: 404 });
  });
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: {
    courses: Object.keys(offered).map((id) => ({
      id, kind: "found", info: {
        prerequisites: id === "CS 4500" ? { s: "CS", n: "3500" } : null, corequisites: null,
        minCredits: id === "CY 3740" ? 1 : 4, maxCredits: id === "CY 3740" ? 1 : 4,
      },
    })),
  } }));
  await page.route("**/api/banner/offerings", (route) => {
    const body = route.request().postDataJSON();
    expect(Object.keys(body)).toEqual(["keys"]);
    expect(body.keys.every((id: string) => /^[A-Z]+ \d{4}$/.test(id))).toBe(true);
    return route.fulfill({ json: { checkedTerms: [...both, "202650"].sort().reverse(), checkedKeys: body.keys, offered } });
  });
}

async function savedTerms(page: Page): Promise<DegreePlanTerm[]> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).degreePlans[0].terms, storage);
}

test("review a prerequisite cascade, cancel, then accept one move and reload", async ({ page }) => {
  const terms = [semester("fall", 2030, ["CS 3500"]), semester("spring", 2031, ["CS 4500"]), semester("fall", 2031, ["CS 4100"])];
  terms[0].courses[0].crn = "12345";
  await setup(page, terms, { "CS 3500": spring, "CS 4500": both, "CS 4100": fall });
  await page.goto("/degree");
  await expect(page.getByText(/Offering prediction.*CS 3500/)).toBeVisible();
  const open = page.getByRole("button", { name: "Reorganize plan" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Reorganize plan" });
  const dependent = dialog.getByRole("checkbox", { name: /Move CS 4500/ });
  await expect(dependent).toBeChecked();
  await expect(dialog.getByText("Clears the original section pin.")).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect((await savedTerms(page))[0].courses[0].crn).toBe("12345");
  await open.click();
  await dependent.uncheck();
  await expect(dialog.getByText(/Partial changes/)).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Fall 2031" })).toHaveCount(0);
  await expect(dialog.getByRole("region", { name: "Spring 2031" }).getByText("After · 8 credits")).toBeVisible();
  const first = dialog.getByRole("checkbox", { name: /Move CS 3500/ });
  await first.uncheck();
  await expect(dialog.getByRole("button", { name: "Accept 0" })).toBeDisabled();
  await first.check();
  await dialog.getByRole("button", { name: "Accept 1" }).click();
  await expect(page.getByText(/Updated your degree plan/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/CS 4500 is missing CS 3500/)).toBeVisible();
  const saved = await savedTerms(page);
  expect(saved.map((term) => term.courses.map((row) => row.label))).toEqual([[], ["CS 4500", "CS 3500"], ["CS 4100"]]);
  expect(saved[1].courses[1].crn).toBeFalsy();
});

test("a stored semester overrides predictions without switching the term picker", async ({ page }) => {
  await setup(page, [semester("spring", 2031, ["CS 3000", "MATH 2331"]), semester("fall", 2031, ["CS 4100"])],
    { "CS 3000": fall, "MATH 2331": both, "CS 4100": fall });
  await page.route("**/api/catalog/203130", (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: catalog("203130", ["CS 3000", "MATH 2331"]) });
  });
  await page.goto("/degree");
  await expect(page.getByText(/CS 3000 overlaps MATH 2331/)).toBeVisible();
  await expect(page.getByText(/Offering prediction.*CS 3000/)).toHaveCount(0);
  await page.getByRole("button", { name: "Reorganize plan" }).click();
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByText(/CS 3000 overlaps MATH 2331/)).toHaveCount(0);
  expect((await savedTerms(page))[1].courses.map((row) => row.label)).toEqual(["CS 4100", "CS 3000"]);
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).preferences.selectedTermCode, storage)).toBe("202730");
});

test("a co-op with no catalog section stays in place without an offering lookup or warning", async ({ page }) => {
  const coop = semester("spring", 2027, ["COOP 3945"]);
  coop.courses[0].credits = 0;
  await setup(page, [coop, semester("fall", 2027, ["CS 1000", "CS 4100"])], { "CS 1000": spring, "CS 4100": fall });
  const checked: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/banner/offerings")) checked.push(...request.postDataJSON().keys);
  });
  await page.goto("/degree");
  await page.getByRole("button", { name: "Reorganize plan" }).click();
  const dialog = page.getByRole("dialog", { name: "Reorganize plan" });
  await expect(dialog.getByRole("checkbox", { name: /Move CS 1000 .* to Spring 2027/ })).toBeChecked();
  expect(checked).toContain("CS 1000");
  expect(checked).not.toContain("COOP 3945");
  await expect(dialog.getByText(/unknown for .*COOP 3945/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByText(/Updated your degree plan/)).toBeVisible();
  expect((await savedTerms(page))[0].courses.map((row) => row.label)).toEqual(["COOP 3945", "CS 1000"]);
});

test("loading an audit allows a replacement and restores the finish estimate", async ({ page }) => {
  await setup(page, [semester("spring", 2031, ["CY 2550"])], { "CY 2550": fall, "CY 3740": spring });
  await page.route("**/api/catalog-site**", (route) => route.fulfill({ contentType: "text/html",
    body: route.request().url().includes("azindex")
      ? '<a href="/undergraduate/computer-information-science/computer-science/bscs/">Computer Science, BSCS</a>'
      : `<div id="programrequirementstextcontainer" class="tab_content">
          <h2>Major Requirements</h2><table class="sc_courselist"><tbody>
          <tr><td class="codecol"><a class="bubblelink code">CY&#160;2550</a></td><td>Security</td><td class="hourscol">4</td></tr>
          <tr class="orclass"><td class="codecol orclass">or <a class="bubblelink code">CY&#160;3740</a></td><td colspan="2">Systems</td></tr>
          </tbody></table></div>`,
  }));
  await page.goto("/degree");
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await expect(page.getByText("planned", { exact: true })).toBeVisible();
  await expect(page.getByText("Spring 2031 may need changes.")).toBeVisible();
  await page.getByRole("button", { name: "Reorganize plan" }).click();
  await expect(page.getByRole("checkbox", { name: /Replace CY 2550 with CY 3740/ })).toBeChecked();
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByText("On track to finish after Spring 2031")).toBeVisible();
  expect((await savedTerms(page))[0].courses[0]).toMatchObject({ label: "CY 3740", credits: 1 });
});

test("missing history stays unknown and never asserts a conflict", async ({ page }) => {
  await setup(page, [semester("spring", 2031, ["CS 3386"])], {});
  await page.route("**/api/banner/offerings", (route) => route.fulfill({ status: 503 }));
  await page.goto("/degree");
  await expect(page.getByText(/Some offerings are unknown/)).toBeVisible();
  await page.getByRole("button", { name: "Reorganize plan" }).click();
  await expect(page.getByText("No changes suggested by the available data.")).toBeVisible();
});

test("a late program response keeps the accepted move and its sibling row", async ({ page }) => {
  await setup(page, [semester("spring", 2031, ["CS 3000", "CS 3000"]), semester("fall", 2031, ["CS 4100"])],
    { "CS 3000": fall, "CS 4100": fall });
  let finishProgram!: () => void;
  const pending = new Promise<void>((resolve) => { finishProgram = resolve; });
  await page.route("**/api/catalog-site**", async (route) => {
    if (route.request().url().includes("azindex")) {
      await route.fulfill({ contentType: "text/html", body: '<a href="/undergraduate/computer-information-science/computer-science/bscs/">Computer Science, BSCS</a>' });
      return;
    }
    await pending;
    await route.fulfill({ contentType: "text/html", body: `<div id="programrequirementstextcontainer" class="tab_content">
      <h2>Major Requirements</h2><table class="sc_courselist"><tbody>
      <tr><td class="codecol"><a class="bubblelink code">CS&#160;4100</a></td><td>Course</td><td class="hourscol">4</td></tr>
      </tbody></table></div>` });
  });
  await page.goto("/degree");
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await expect(page.getByText(/Reading Computer Science/)).toBeVisible();
  await page.getByRole("button", { name: "Reorganize plan" }).click();
  await page.getByRole("checkbox", { name: /Move CS 3000 \(2\)/ }).uncheck();
  await page.getByRole("button", { name: "Accept 1" }).click();
  await expect(page.getByText(/Updated your degree plan/)).toBeVisible();
  finishProgram();
  await expect(page.getByText("planned", { exact: true })).toBeVisible();
  const terms = await savedTerms(page);
  expect(terms[0].courses.map((row) => row.id)).toEqual(["spring-2031-1"]);
  expect(terms[1].courses.map((row) => row.id)).toEqual(["fall-2031-0", "spring-2031-0"]);
});

test("a delay gives the offering reason once on its change", async ({ page }) => {
  await setup(page, [semester("spring", 2031, ["CS 3386"])], { "CS 3386": fall });
  await page.goto("/degree");
  await page.getByRole("button", { name: "Reorganize plan" }).click();
  const dialog = page.getByRole("dialog", { name: "Reorganize plan" });
  await expect(dialog.getByRole("status")).toContainText("Last planned semester is Fall 2031 instead of Spring 2031.");
  const reason = "CS 3386 has only been offered in fall";
  await expect(dialog.getByRole("checkbox", { name: new RegExp(reason) })).toBeChecked();
  expect((await dialog.innerText()).match(new RegExp(reason, "g"))).toHaveLength(1);
  await expect(dialog.getByRole("status")).not.toContainText("The remaining courses need more time.");
  await expect(page.getByText(/Load a program below/)).toHaveCount(0);
});

test("the worker checks both bundled terms even when the selected catalog changes", async ({ page }) => {
  const terms = [semester("fall", 2026, ["MGMT 3380"]), semester("spring", 2027, ["INTB 3205"])];
  await setup(page, terms, { "MGMT 3380": both, "INTB 3205": both });
  await page.clock.setFixedTime(new Date("2026-08-01T12:00:00Z"));
  const planned = new Set(["MGMT 3380", "INTB 3205"]);
  for (const code of ["202710", "202730"]) {
    const bytes = readFileSync(`data/term-${code}.json.gz`);
    const snapshot: TermCatalog = JSON.parse(gunzipSync(bytes).toString());
    const relevant = (course: CourseKey) => planned.has(`${course.subject} ${course.number}`);
    await page.route(`**/api/catalog/${code}`, (route) => route.fulfill({ json: {
      ...snapshot, courses: snapshot.courses.filter(relevant), sections: snapshot.sections.filter(relevant),
    } }));
  }
  await page.route("**/api/catalog/*/details", (route) => route.fulfill({ json: { remaining: 0 } }));
  await page.goto("/degree");
  const open = page.getByRole("button", { name: "Reorganize plan" });
  const dialog = page.getByRole("dialog", { name: "Reorganize plan" });
  const picker = page.locator("#term-select");
  for (const code of ["202730", "202710"]) {
    await picker.selectOption(code);
    await open.click();
    await expect(dialog.getByRole("status")).not.toContainText("Looking for");
    await expect(dialog.getByRole("checkbox", { name: /Move MGMT 3380 from Fall 2026 to Spring 2027/ })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /Move INTB 3205 from Spring 2027 to Fall 2026/ })).toBeChecked();
    if (code === "202730") await page.keyboard.press("Escape");
  }
  await dialog.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByText(/Updated your degree plan/)).toBeVisible();
  expect((await savedTerms(page)).map((term) => term.courses.map((row) => row.label))).toEqual([["INTB 3205"], ["MGMT 3380"]]);
  await open.click();
  await expect(dialog.getByRole("status")).toHaveText("No changes suggested by the available data.");
});

const beforeCutoff = new Date("2027-05-15T03:59:59Z");
const cutoff = new Date("2027-05-15T04:00:00Z");
const summer = ["202650"];

async function openSummerPlan(page: Page, overlap = false) {
  const terms = overlap
    ? [semester("summerFull", 2027, ["CS 3500"]), semester("summerB", 2027, ["CS 4100"])]
    : [semester("summerA", 2027, ["CS 3500"]), semester("fall", 2027, ["CS 4100"])];
  await setup(page, terms, { "CS 3500": summer, "CS 4100": summer }, new Date("2027-05-15T03:55:00Z"));
  const code = overlap ? "202750" : "202740";
  await page.route(`**/api/catalog/${code}`, (route) => route.fulfill({ json: catalog(code, ["CS 3500"]) }));
  if (overlap) await page.route("**/api/catalog/202760", (route) => route.fulfill({ json: catalog("202760", ["CS 4100"]) }));
  await page.goto("/degree");
  const open = page.getByRole("button", { name: "Reorganize plan" });
  await expect(open).toBeEnabled();
  await page.clock.pauseAt(beforeCutoff);
  return open;
}

test("a search started after the summer cutoff uses the current time", async ({ page }) => {
  const open = await openSummerPlan(page);
  await page.clock.setSystemTime(cutoff);
  await open.click();
  const change = page.getByRole("dialog").getByRole("checkbox");
  await expect(change).toBeChecked();
  await expect(change).toHaveAccessibleName(/to Summer B 2027/);
});

test("accepting a stale summer preview runs a fresh search before saving", async ({ page }) => {
  const open = await openSummerPlan(page);
  await open.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: /to Summer 2027/ })).toBeChecked();
  // No timer or tab resume event gets a chance to refresh the preview.
  await page.clock.setSystemTime(cutoff);
  await dialog.getByRole("button", { name: "Accept all" }).click();
  expect((await savedTerms(page)).map((term) => term.season)).toEqual(["summerA", "fall"]);
  await expect(dialog.getByRole("checkbox", { name: /to Summer B 2027/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Accept all" }).click();
  await expect(page.getByText(/Updated your degree plan/)).toBeVisible();
  expect((await savedTerms(page))[1]).toMatchObject({ season: "summerB", courses: [{ label: "CS 4100" }] });
});

for (const event of ["timer", "tab resume"]) {
  test(`semester checks update at the summer cutoff on ${event}`, async ({ page }) => {
    await openSummerPlan(page, true);
    await expect(page.getByText("No conflict-free schedule. CS 3500 overlaps CS 4100.")).toBeVisible();
    if (event === "timer") await page.clock.runFor(1000);
    else {
      await page.clock.setSystemTime(cutoff);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    }
    await expect(page.getByText("No conflict-free schedule. CS 4100 overlaps CS 3500.")).toBeVisible({ timeout: 5000 });
  });
}
