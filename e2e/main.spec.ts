import { expect, test, type Page } from "@playwright/test";

const NOTICE = "Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.";

test("home, search, and a course page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(NOTICE).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Build the term before Banner does it for you." })).toBeVisible();
  await page.getByLabel("Search courses").fill("CS 3000");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/search\?q=CS(\+|%20)3000/);
  const course = page.getByRole("link", { name: /CS 3000/ }).first();
  await expect(course).toBeVisible();
  await course.click();
  await expect(page).toHaveURL(/\/course\/202730\/CS\/3000/);
  await expect(page.getByRole("heading", { name: "Algorithms and Data" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Prerequisites" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sections" })).toBeVisible();
});

test("deep link to a section and the schedule builder", async ({ page }) => {
  await page.goto("/course/202710/CS/3000");
  await expect(page.getByRole("heading", { name: "Algorithms and Data" })).toBeVisible();
  const crn = page.locator("table a").first();
  await expect(crn).toBeVisible();
  const code = (await crn.textContent())?.trim();
  expect(code).toMatch(/^\d{5}$/);
  await page.goto(`/section/202710/${code}`);
  await expect(page.getByRole("heading", { name: /CS 3000/ })).toBeVisible();
  await page.getByRole("button", { name: "Add course" }).click();
  await page.goto("/schedule");
  await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  await expect(page.getByText("CS 3000").first()).toBeVisible();
});

test("rooms, settings, and the license", async ({ page }) => {
  await page.goto("/rooms");
  await expect(page.getByRole("heading", { name: "Free rooms" })).toBeVisible();
  await expect(page.getByText(/free/).first()).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export JSON" })).toBeVisible();
  await page.goto("/legal");
  await expect(page.getByText(NOTICE).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "GNU Affero General Public License v3.0" })).toBeVisible();
});

test("schedule generator and natural-language preferences", async ({ page }) => {
  await page.goto("/schedule");
  await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /CS 3000 · Algorithms and Data/ }).click();
  await expect(page.getByRole("link", { name: "CS 3000" })).toBeVisible();
  await page.getByLabel("Describe the week").fill("no classes before 10am, Fridays off, prefer afternoons");
  await page.getByRole("button", { name: "Read that into preferences" }).click();
  await expect(page.getByText(/No classes before/)).toBeVisible();
  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText(/\d+ schedules? fit\.|don't share a conflict-free week|No section/)).toBeVisible();
});

async function mockAuditCatalog(page: Page) {
  const indexHtml = `<a href="/undergraduate/computer-information-science/computer-science/bscs/">Computer Science, BSCS</a>`;
  const programHtml = `
<html><body>
<div id="programrequirementstextcontainer" class="tab_content">
<p>Complete all courses listed below unless otherwise indicated.</p>
<h2>Major Requirements</h2>
<table class="sc_courselist"><tbody>
<tr class="even areaheader firstrow"><td colspan="2"><span class="courselistcomment areaheader">Required Courses</span></td><td class="hourscol"></td></tr>
<tr class="odd"><td class="codecol"><a class="bubblelink code">CS&#160;3000</a></td><td>Algorithms and Data</td><td class="hourscol">4</td></tr>
<tr class="even lastrow"><td class="codecol"><a class="bubblelink code">CS&#160;4500</a></td><td>Software Development</td><td class="hourscol">4</td></tr>
</tbody></table>
</div>
</body></html>`;
  await page.route("**/api/catalog-site**", async (route) => {
    const target = new URL(route.request().url()).searchParams.get("url") ?? "";
    const body = target.includes("azindex") ? indexHtml : programHtml;
    await route.fulfill({ status: 200, contentType: "text/html", body });
  });
}

test("degree plan PDF round-trip and a catalog audit", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByLabel("Plan name").fill("Audit plan");
  await page.getByPlaceholder("CS 2500").fill("CS 3000");
  await page.getByRole("button", { name: "Add completed" }).click();
  await expect(page.getByRole("link", { name: "CS 3000" })).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export PDF" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const pdfPath = await download.path();
  expect(pdfPath).toBeTruthy();

  await page.locator('input[type="file"]').setInputFiles(pdfPath!);
  await expect(page.getByText(/Imported/)).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 3000" }).first()).toBeVisible();

  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await expect(page.getByText("Reading Computer Science, BSCS…")).toHaveCount(0);
  const requirement = page.locator("li").filter({ hasText: "CS 4500" });
  await expect(requirement.first()).toBeVisible();
  await expect(requirement.filter({ hasText: /complete|partial|missing|planned/ }).first()).toBeVisible();
  await expect(page.locator("li").filter({ hasText: "CS 3000" }).filter({ hasText: /complete|partial|missing|planned/ }).first()).toBeVisible();
});

test("program search keeps matches past the first forty", async ({ page }) => {
  const links = Array.from({ length: 45 }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");
    return `<a href="/undergraduate/sample/p${n}/">Applied Science ${n}, BS</a>`;
  });
  links.push(`<a href="/undergraduate/computer-information-science/computer-science/bscs-oak/">Zed Computer Science, BSCS (Oakland)</a>`);
  const indexHtml = links.join("");
  const programHtml = `
<html><body>
<div id="programrequirementstextcontainer" class="tab_content">
<table class="sc_courselist"><tbody>
<tr class="odd"><td class="codecol"><a class="bubblelink code">CS&#160;3000</a></td><td>Algorithms and Data</td><td class="hourscol">4</td></tr>
</tbody></table>
</div>
</body></html>`;
  await page.route("**/api/catalog-site**", async (route) => {
    const target = new URL(route.request().url()).searchParams.get("url") ?? "";
    const body = target.includes("azindex") ? indexHtml : programHtml;
    await route.fulfill({ status: 200, contentType: "text/html", body });
  });

  await page.goto("/degree");
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Applied Science 01, BS" }).click();
  await expect(page.getByText("Start a degree plan before choosing a program.")).toBeVisible();

  await page.getByPlaceholder("Computer Science, BS").fill("Science");
  const hidden = page.getByRole("button", { name: "Zed Computer Science, BSCS (Oakland)" });
  await expect(hidden).toBeVisible();
  await page.getByRole("button", { name: "New plan" }).click();
  await hidden.click();
  await expect(page.getByText("Reading Zed Computer Science, BSCS (Oakland)…")).toHaveCount(0);
  await expect(page.locator("li").filter({ hasText: "CS 3000" }).first()).toBeVisible();
});

test("degree plan, professors, and the watchlist", async ({ page }) => {
  await page.goto("/degree");
  await expect(page.getByRole("heading", { name: "Degree plan" })).toBeVisible();
  await page.getByRole("button", { name: "New plan" }).click();
  await expect(page.getByLabel("Plan name")).toBeVisible();
  await page.goto("/professors");
  await expect(page.getByRole("heading", { name: "Professors" })).toBeVisible();
  await page.goto("/watchlist");
  await expect(page.getByRole("heading", { name: "Seat alerts" })).toBeVisible();
});

async function loadAudit(page: Page) {
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const heading = page.getByRole("heading", { name: "Substitutions, petitions, and waivers" });
  await expect(heading).toBeVisible();
  return heading;
}

async function openAuditWithCompletedCourse(page: Page) {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByLabel("Course to add").fill("CS 3200");
  await page.getByRole("button", { name: "Add completed" }).click();
  return loadAudit(page);
}

test("waivers and course substitutions update only the selected audit requirements", async ({ page }) => {
  await openAuditWithCompletedCourse(page);
  const rule = (code: string) => page.getByRole("listitem").filter({
    has: page.getByText(code, { exact: true }),
  });
  const algorithms = rule("CS 3000");
  const software = rule("CS 4500");
  await expect(algorithms).toContainText("missing");
  await expect(software).toContainText("missing");

  const requirement = page.getByRole("combobox", { name: "Requirement" });
  const change = page.getByRole("combobox", { name: "Change" });
  const add = page.getByRole("button", { name: "Add to the plan" });
  await requirement.selectOption({ label: "CS 4500" });
  await change.selectOption({ label: "Waiver" });
  await page.getByLabel("Note", { exact: true }).fill("Waiver example");
  await add.click();
  await expect(software).toContainText("waived");
  await expect(algorithms).toContainText("missing");

  await requirement.selectOption({ label: "CS 3000" });
  await change.selectOption({ label: "Count a course" });
  await page.getByLabel("Plan row").selectOption({ label: "CS 3200 · completed" });
  await page.getByLabel("Note", { exact: true }).fill("Substitution example");
  await add.click();
  await expect(algorithms).toContainText("complete");
  await expect(algorithms).toContainText("CS 3200");

  await page.reload();
  await loadAudit(page);
  await expect(software).toContainText("waived");
  await expect(algorithms).toContainText("complete");
  const waiver = page.getByRole("listitem").filter({ hasText: "Waiver example" });
  const substitution = page.getByRole("listitem").filter({ hasText: "Substitution example" });
  await waiver.getByRole("button", { name: "Remove waiver for CS 4500" }).press("Enter");
  await expect(software).toContainText("missing");
  await expect(algorithms).toContainText("complete");
  await expect(add).toBeFocused();
  await substitution.getByRole("button", { name: "Remove substitution for CS 3000" }).press("Enter");
  await expect(algorithms).toContainText("missing");
  await expect(add).toBeFocused();
  await expect(algorithms).not.toContainText("CS 3200");
  await expect(page.getByRole("link", { name: "CS 3200" })).toBeVisible();
});

async function mockSuggestions(page: Page, source: string, candidates: string[]) {
  await page.route("**/api/banner/course-info", (route) => {
    const { plan } = route.request().postDataJSON();
    const suggestions = plan.courseEquivalences.length ? [] : candidates.map((number) => ({
      course: { subject: "CS", number: source }, candidate: { subject: "CS", number }, together: 1, total: 1,
    }));
    return route.fulfill({ json: { suggestions: [{ id: `CS ${source}`, suggestions }] } });
  });
}

test("plan equivalence suggestions return focus beside the remaining suggestions", async ({ page }) => {
  await mockSuggestions(page, "9998", ["3000", "3200"]);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByLabel("Course to add").fill("CS 9998");
  await page.getByRole("button", { name: "Add completed" }).click();
  const addSemester = page.getByRole("button", { name: "Add semester" });
  await page.getByRole("button", { name: "Dismiss suggestion for CS 9998 and CS 3000" }).press("Enter");
  const confirm = page.getByRole("button", { name: "Confirm that CS 9998 counts as CS 3200" });
  await expect(confirm).toBeVisible();
  await expect(addSemester).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("CS 9998 now counts as CS 3200")).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(addSemester).toBeFocused();
});

test("audit suggestions and equivalence removal keep keyboard focus in the audit", async ({ page }) => {
  await mockSuggestions(page, "4500", ["3200"]);
  const heading = await openAuditWithCompletedCourse(page);
  const confirm = page.getByRole("button", { name: "Confirm that CS 3200 counts as CS 4500" });
  await confirm.press("Enter");
  await expect(confirm).toHaveCount(0);
  await expect(heading).toBeFocused();
  const remove = page.getByRole("button", { name: "Remove equivalence for CS 3200 and CS 4500" });
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add equivalence" })).toBeFocused();
  const dismiss = page.getByRole("button", { name: "Dismiss suggestion for CS 3200 and CS 4500" });
  await dismiss.press("Enter");
  await expect(dismiss).toHaveCount(0);
  await expect(heading).toBeFocused();
});

test("renumbering decisions return focus to the substitutions heading", async ({ page }) => {
  await page.route("**/api/banner/course-info", (route) => route.fulfill({
    json: {
      courses: ["3000", "4500"].map((number) => ({
        id: `CS ${number}`, kind: "found", info: { isRetired: true, sourceTerm: "202510" },
      })),
    },
  }));
  const heading = await openAuditWithCompletedCourse(page);
  await page.getByRole("combobox", { name: "Change" }).selectOption({ label: "Count a course" });
  for (const [code, decision] of [["CS 3000", "Keep as substitution"], ["CS 4500", "Same course, new number"]]) {
    await page.getByRole("combobox", { name: "Requirement" }).selectOption({ label: code });
    await page.getByRole("button", { name: "Add to the plan" }).click();
    const button = page.getByRole("button", { name: decision });
    await button.press("Enter");
    await expect(button).toHaveCount(0);
    await expect(heading).toBeFocused();
  }
  await expect(page.getByRole("button", { name: "Remove substitution for CS 3000" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove equivalence for CS 3200 and CS 4500" })).toBeVisible();
});
