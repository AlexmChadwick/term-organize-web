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

async function mockAuditCatalog(page: Page, notes = "") {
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
${notes}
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

test("the audit counts a planned retake and a zero-credit co-op without offering withdrawals as substitutions", async ({ page }) => {
  await mockAuditCatalog(page, `
    <h2>NUpath Requirements</h2>
    <p>Complete the NUpath requirements.</p>
    <p>Integration Experience is satisfied through co-op.</p>
  `);
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: {
    attributes: [
      { id: "CS 3000", type: "found", codes: ["NCAD"] },
      { id: "CS 4500", type: "found", codes: ["NCEI", "NCWI"] },
      { id: "COOP 3946", type: "found", codes: [] },
    ],
  } }));
  await page.goto("/degree");
  await page.locator('input[type="file"]').setInputFiles({
    name: "retake.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(`Completed Courses:
      CS 3000 (0.0 Hours) Algorithms and Data
      CS 4500 (0.0 Hours) Software Development
      COOP 3946 (0.0 Hours) Co-op Work Experience
      Fall 2026 (4.0 Hours)
      CS 3000 (4.0 Hours) Algorithms and Data`),
  });
  await expect(page.getByText(/1 course appears more than once.*Only copies with credit/)).toBeVisible();
  await expect(page.getByText("Also planned in Fall 2026. Only copies with credit can fill course requirements.")).toBeVisible();
  await expect(page.getByText("Already in your completed courses. Only copies with credit can fill course requirements.")).toBeVisible();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const algorithms = page.getByRole("listitem").filter({ has: page.locator("strong", { hasText: "CS 3000" }) });
  await expect(algorithms).toContainText("planned");
  await expect(algorithms).toContainText("CS 3000 (2)");
  await expect(page.getByRole("listitem").filter({ has: page.locator("strong", { hasText: "CS 4500" }) })).toContainText("missing");
  await expect(page.getByText(/2 of 13 met/)).toBeVisible();
  await expect(page.getByText(/COOP 3946 completed/)).toBeVisible();
  await page.getByRole("combobox", { name: "Change" }).selectOption({ label: "Count a course" });
  await expect(page.getByLabel("Plan row").locator("option")).toHaveText(["CS 3000 · Fall 2026"]);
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

test("waivers and course substitutions update only the selected audit requirements", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByPlaceholder("CS 2500").fill("CS 3200");
  await page.getByRole("button", { name: "Add completed" }).click();

  async function loadAudit() {
    await page.getByRole("button", { name: "Load programs" }).click();
    await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
    await expect(page.getByRole("heading", { name: "Substitutions, petitions, and waivers" })).toBeVisible();
  }
  await loadAudit();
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
  await loadAudit();
  await expect(software).toContainText("waived");
  await expect(algorithms).toContainText("complete");
  const waiver = page.getByRole("listitem").filter({ hasText: "Waiver example" });
  const substitution = page.getByRole("listitem").filter({ hasText: "Substitution example" });
  await waiver.getByRole("button", { name: "Remove" }).click();
  await expect(software).toContainText("missing");
  await expect(algorithms).toContainText("complete");
  await substitution.getByRole("button", { name: "Remove" }).click();
  await expect(algorithms).toContainText("missing");
  await expect(algorithms).not.toContainText("CS 3200");
  await expect(page.getByRole("link", { name: "CS 3200" })).toBeVisible();
});
