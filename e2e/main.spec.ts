import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { CourseFactsRequest } from "../src/lib/plan-course-info";
import { textFromPDF } from "../src/lib/pdf-text";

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
  const backup = page.getByRole("button", { name: "Export JSON" });
  await expect(backup).toBeVisible();
  await expect(backup).toHaveAccessibleDescription(/full backup.*student names and IDs.*checkbox does not apply/);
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

async function mockAuditCatalog(page: Page, waitForProgram?: Promise<void>) {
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
    if (!target.includes("azindex")) await waitForProgram;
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
  await page.getByRole("button", { name: "Import as new plan" }).click();
  await expect(page.getByRole("status", { name: "Degree plan updates", exact: true })).toHaveText("Imported Audit plan 2.");
  await expect(page.getByLabel("Plan name")).toHaveValue("Audit plan 2");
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

async function checkPlanDownload(page: Page, format: "PDF" | "text", name: string, includeStudent: boolean) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export " + format }).click();
  const downloaded = await pending;
  expect(downloaded.suggestedFilename()).toBe(name + (format === "PDF" ? ".pdf" : ".txt"));
  const path = await downloaded.path();
  const bytes = await readFile(path);
  if (format === "PDF") {
    const doc = await PDFDocument.load(bytes);
    expect(doc.getTitle()).toContain(name);
    expect([doc.getTitle(), doc.getAuthor(), doc.getSubject(), doc.getKeywords(), doc.getCreator()].join()).not.toMatch(/ID-FIXTURE|TEST ONLY/);
  }
  const text = format === "PDF" ? await textFromPDF(bytes) : bytes.toString("utf8");
  expect(text).toContain(name);
  if (includeStudent) {
    expect(text).toMatch(/Student:\s+TEST ONLY/);
    expect(text).toMatch(/StudentID:\s+ID-FIXTURE/);
  } else {
    expect(text).not.toMatch(/Student|ID-FIXTURE|TEST ONLY/);
  }
  return path;
}

test("keyboard import focuses the choices and announces the saved name, cancellation and errors", async ({ page }) => {
  // Keep interception active across repeated keyboard opens of the native picker.
  page.on("filechooser", async (picker) => {
    await picker.setFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("Plan Name: Sample") });
  });
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  const status = page.getByRole("status", { name: "Degree plan updates", exact: true });
  const choices = page.getByRole("group", { name: "Import options" });
  const chooseSample = async () => {
    await expect(file).toBeFocused();
    await page.keyboard.press("Enter");
  };
  await page.getByLabel("Save student name and ID").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("label").filter({ has: file })).toHaveCSS("outline-style", "solid");
  await chooseSample();
  await expect(status).toHaveText("Imported Sample.");
  await chooseSample();
  await expect(choices).toBeFocused();
  await expect(choices).toHaveAccessibleDescription(/Updating replaces its courses and student details/);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Import as new plan" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toHaveText("Imported Sample 2.");
  await expect(page.getByLabel("Plan name")).toHaveValue("Sample 2");
  await chooseSample();
  await expect(choices).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(status).toHaveText("Import canceled.");
  await expect(file).toBeFocused();
  await file.setInputFiles({ name: "invalid.txt", mimeType: "text/plain", buffer: Buffer.from("Unrecognized file") });
  await expect(status).toHaveText(/doesn't look like a degree audit plan/);
});

test("private headers after a carriage return stay out of saved plans and downloads", async ({ page }) => {
  await page.goto("/degree");
  await page.locator('input[type="file"]').setInputFiles({
    name: "ID-FIXTURE.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Sample\rStudentID: ID-FIXTURE\u2028Student: TEST ONLY\nCompleted Courses:\nCS 4973 (1 Hour) Seminar"),
  });
  await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
  const stored = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
  expect(JSON.parse(stored!).degreePlans).toMatchObject([{ name: "Sample" }]);
  expect(stored).not.toMatch(/TEST ONLY|ID-FIXTURE/);
  await checkPlanDownload(page, "PDF", "Sample", false);
  await checkPlanDownload(page, "text", "Sample", false);
});

async function columnPDF(label: string, fragmentGap?: number) {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const column = (text: string, y: number) => {
    const x = 300;
    const size = 12;
    if (fragmentGap === undefined) {
      sheet.drawText(text, { x, y, size });
      return;
    }
    const prefix = text.slice(0, 3);
    sheet.drawText(prefix, { x, y, size, font: bold });
    sheet.drawText(text.slice(3), { x: x + bold.widthOfTextAtSize(prefix, size) + fragmentGap, y, size });
  };
  sheet.drawText("Plan Name: Sample", { x: 30, y: 650, size: 12 });
  column(label + ": ID-FIXTURE", 650);
  sheet.drawText("Program: CS", { x: 30, y: 620, size: 12 });
  column("Student: TEST ONLY", 620);
  return { name: "ID-FIXTURE.pdf", mimeType: "application/pdf", buffer: Buffer.from(await doc.save()) };
}

for (const { label, gap } of [
  { label: "StudentID", gap: undefined },
  { label: "Student ID", gap: undefined },
  { label: "StudentID", gap: 0 },
]) {
  test(`side-by-side PDF fields keep ${gap === 0 ? "mixed-font " : ""}${label} out of storage, notices and both downloads`, async ({ page }) => {
    await page.goto("/degree");
    const file = page.getByLabel("Import PDF or text");
    await expect(page.getByLabel("Save student name and ID")).not.toBeChecked();
    await file.setInputFiles(await columnPDF(label, gap));
    await expect(page.getByRole("status", { name: "Degree plan updates", exact: true })).toHaveText("Imported Sample.");
    await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
    const stored = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
    expect(JSON.parse(stored!).degreePlans).toMatchObject([{ name: "Sample", program: "CS" }]);
    expect(stored).not.toMatch(/TEST ONLY|ID-FIXTURE/);
    await checkPlanDownload(page, "PDF", "Sample", false);
    await checkPlanDownload(page, "text", "Sample", false);

    await file.setInputFiles(gap === 0 ? await columnPDF(label, 4) : {
      name: "combined.txt", mimeType: "text/plain", buffer: Buffer.from(`Plan Name: Other ${label}: ID-FIXTURE`),
    });
    await expect(page.getByRole("status", { name: "Degree plan updates", exact: true })).toHaveText(/each header on its own line/);
    await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
    expect(await page.evaluate(() => localStorage.getItem("term-organize.user.v1"))).toBe(stored);
  });
}

test("course lookups send only catalog keys and flags after opt-in, reload and update", async ({ page }) => {
  const requests: unknown[] = [];
  await page.route("**/api/banner/course-info", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  await page.goto("/degree");
  const upload = async (number: string) => {
    await page.getByLabel("Save student name and ID").check();
    await page.getByLabel("Import PDF or text").setInputFiles({
      name: "private.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(`Plan Name: Private\nStudent: TEST ONLY\nStudentID: ID-FIXTURE\nCompleted Courses:\nCS ${number} (4 Hours) Local title`),
    });
  };
  const checkLookup = async (count: number, number: string) => {
    await expect(page.getByLabel("Include student name and ID")).toBeVisible();
    await expect.poll(() => requests.length).toBe(count);
    expect(requests[count - 1]).toEqual({ keys: [{ subject: "CS", number }], attributes: true, suggest: true });
  };
  await upload("4973");
  await checkLookup(1, "4973");
  await page.reload();
  await checkLookup(2, "4973");
  await upload("3000");
  await page.getByRole("button", { name: "Update existing plan" }).click();
  await checkLookup(3, "3000");
});

test("student details need separate consent for each import and export", async ({ page }) => {
  await page.goto("/degree");
  const keep = page.getByLabel("Save student name and ID with the next imported plan");
  const include = page.getByLabel("Include student name and ID in the next export");
  const file = page.locator('input[type="file"]');
  const sample = {
    name: "fixture.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Privacy\nStudent: TEST ONLY\nStudentID: ID-FIXTURE\nCompleted Courses:\nCS 4973 (1 Hour) Seminar"),
  };
  await expect(keep).not.toBeChecked();
  await keep.check();
  await file.setInputFiles(sample);
  await expect(include).toBeVisible();
  await expect(include).not.toBeChecked();
  await expect(keep).not.toBeChecked();
  await include.check();
  const pdf = await checkPlanDownload(page, "PDF", "Privacy", true);
  await expect(include).not.toBeChecked();
  await checkPlanDownload(page, "PDF", "Privacy", false);
  await include.check();
  await checkPlanDownload(page, "text", "Privacy", true);
  await expect(include).not.toBeChecked();
  await checkPlanDownload(page, "text", "Privacy", false);
  await file.setInputFiles(pdf);
  await page.getByRole("button", { name: "Update existing plan" }).click();
  await expect(include).toHaveCount(0);
  await expect(page.getByLabel("Plan name")).toHaveValue("Privacy");
});

test("an unsupported student glyph explains the text option and consumes export consent", async ({ page }) => {
  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await page.goto("/degree");
  await page.getByLabel("Save student name and ID").check();
  await page.getByLabel("Import PDF or text").setInputFiles({
    name: "glyph.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Glyph\nStudent: TEST ONLY \u738b\nStudentID: ID-FIXTURE"),
  });
  const include = page.getByLabel("Include student name and ID");
  await include.check();
  await page.getByRole("button", { name: "Export PDF" }).click();
  const status = page.getByRole("status", { name: "Degree plan updates", exact: true });
  await expect(status).toHaveText(/PDF font.*Export text.*check the box again/);
  await expect(status).not.toContainText(/TEST ONLY|ID-FIXTURE|\u738b/);
  await expect(include).not.toBeChecked();
  expect(downloads).toEqual([]);
  await checkPlanDownload(page, "PDF", "Glyph", false);
  await expect(status).toHaveText("PDF export started.");
  await include.check();
  const textPath = await checkPlanDownload(page, "text", "Glyph", true);
  expect(await readFile(textPath, "utf8")).toContain("TEST ONLY \u738b");
  await expect(include).not.toBeChecked();
});

test("a late program response keeps the latest imported courses and discarded student headers private", async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  await mockAuditCatalog(page, gate.promise);
  await page.goto("/degree");
  const file = page.locator('input[type="file"]');
  const sample = (code: string) => ({
    name: "sample.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(`Plan Name: Sample\nProgram: CS\nStudent: TEST ONLY\nStudentID: ID-FIXTURE\nCompleted Courses:\n${code} (4 Hours) Sample`),
  });
  await page.getByLabel("Save student name and ID").check();
  await file.setInputFiles(sample("CS 3000"));
  const consent = page.getByLabel("Include student name and ID");
  await expect(consent).toBeVisible();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await expect(page.getByText(/Reading Computer Science/)).toBeVisible();
  await file.setInputFiles(sample("CS 4500"));
  await page.getByRole("button", { name: "Update existing plan" }).click();
  await expect(consent).toHaveCount(0);
  gate.resolve();
  await expect(page.getByRole("heading", { name: "Substitutions, petitions, and waivers" })).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 4500" })).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 3000" })).toHaveCount(0);
  await expect(consent).toHaveCount(0);
  const saved = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
  expect(saved).not.toMatch(/TEST ONLY|ID-FIXTURE/);
  expect(JSON.parse(saved!).degreePlans).toMatchObject([{
    program: "CS", catalogProgramTitle: "Computer Science, BSCS", completed: [{ label: "CS 4500" }],
  }]);
});

test("catalog year feedback survives a change from the estimate until the user selects a year", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const year = page.getByLabel("Catalog year");
  const estimate = Number(await year.inputValue());
  const current = estimate - 1;
  await page.route("**/api/catalog-site**", (route) => route.fulfill({
    contentType: "text/html",
    body: `Academic Catalog ${current}-${estimate} <a href="/archive/${current - 1}-${current}/">Archive</a>`,
  }));
  await page.getByRole("button", { name: "Load catalog years" }).press("Enter");
  await expect(year).toHaveValue(String(current));
  await page.getByLabel("Plan name").fill("Renamed plan");
  const confirmation = page.getByRole("status").filter({ hasText: "Catalog years loaded." });
  await expect(confirmation).toBeVisible();
  await year.selectOption(String(current - 1));
  await expect(confirmation).toHaveCount(0);
});

test("the audit is scoped to the saved plan and catalog year", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByLabel("Plan name").fill("First");
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const rule = page.getByRole("listitem").filter({ has: page.getByText("CS 4500", { exact: true }) });
  await expect(rule).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({
    name: "second.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Second\nProgram: EE\nCompleted Courses:\nEECE 2150 (4 Hours) Circuits"),
  });
  await expect(page.getByLabel("Plan name")).toHaveValue("Second");
  await expect(rule).toHaveCount(0);
  await page.getByRole("button", { name: "First", exact: true }).click();
  await expect(rule).toBeVisible();
  await page.getByLabel("Catalog year").selectOption({ index: 1 });
  await expect(rule).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Computer Science, BSCS" })).toHaveCount(0);
});

test("an invalid course-wide code focuses the field and explains how to correct it", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const change = page.getByRole("combobox", { name: "Change" });
  await change.selectOption({ label: "Count a course" });
  const code = page.getByRole("textbox", { name: "Course code (course-wide)", exact: true });
  const add = page.getByRole("button", { name: "Add to the plan" });
  const error = page.getByRole("alert").filter({ hasText: "CS 4973" });
  for (const invalid of ["4973", "", "CS 4973, CS 3000"]) {
    await code.fill(invalid);
    await add.click();
    await expect(code).toBeFocused();
    await expect(code).toHaveAttribute("aria-invalid", "true");
    await expect(code).toHaveAccessibleDescription(/subject and number.*CS 4973/);
    await expect(error).toBeVisible();
    await expect(page.getByRole("heading", { name: "Saved requirement changes" })).toHaveCount(0);
  }
  await change.selectOption({ label: "Petition (replace the rule)" });
  await expect(error).toHaveCount(0);
  await expect(page.getByLabel("Courses", { exact: true })).toHaveAccessibleDescription("");
  await change.selectOption({ label: "Count a course" });
  await code.fill("4973");
  await add.click();
  await expect(error).toBeVisible();
  await code.fill("CS 4973");
  await expect(error).toHaveCount(0);
  await expect(code).not.toHaveAttribute("aria-invalid", "true");
  await expect(code).toHaveAccessibleDescription("");
  await add.click();
  await expect(page.getByText(/CS 4973 \(course-wide, not in plan\)/)).toBeVisible();
});

test("a typed course-wide substitution can be bound to an imported copy", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  const sample = (rows: string) => ({
    name: "copies.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Copies\nProgram: CS\nCompleted Courses:\n" + rows),
  });
  await file.setInputFiles(sample(""));
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await page.getByRole("combobox", { name: "Requirement" }).selectOption({ label: "CS 4500" });
  await page.getByRole("combobox", { name: "Change" }).selectOption({ label: "Count a course" });
  await page.getByLabel("Course code (course-wide)").fill("CS 4973");
  await page.getByRole("button", { name: "Add to the plan" }).click();
  const binding = page.getByRole("combobox", { name: /Bind CS 4973 to a copy for CS 4500/ });
  await expect(page.getByText(/CS 4973 \(course-wide, not in plan\)/)).toBeVisible();
  await expect(binding).toHaveCount(0);
  await file.setInputFiles(sample("CS 4973 (1 Hour) Logic\nCS 4973 (1.25 Hours) Robotics"));
  await page.getByRole("button", { name: "Update existing plan" }).click();
  await expect(page.getByText(/CS 4973 \(course-wide\)/)).toBeVisible();
  await expect(binding).toHaveValue("");
  const copy = "CS 4973 (2) · completed · 1.25 credits";
  await binding.selectOption({ label: copy });
  const saved = page.getByText("Count a course · CS 4500 · " + copy);
  await expect(saved).toBeVisible();
  const rule = page.getByRole("listitem").filter({ has: page.getByText("CS 4500", { exact: true }) });
  await expect(rule).toContainText("CS 4973 (2)");
  await page.reload();
  await expect(saved).toBeVisible();
});

test("a missing substitution row stays visible after reimport and reload without a catalog", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  const file = page.locator('input[type="file"]');
  const semester = "Fall 2026 (4 Hours)\nCS 4973 (4 Hours) Seminar\n";
  const sample = (copies: number) => ({
    name: "copies.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Copies\nProgram: CS\n" + semester.repeat(copies)),
  });
  await file.setInputFiles(sample(2));
  await expect(page.getByRole("link", { name: "CS 4973 (2)" })).toBeVisible();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await page.getByRole("combobox", { name: "Requirement" }).selectOption({ label: "CS 4500" });
  await page.getByRole("combobox", { name: "Change" }).selectOption({ label: "Count a course" });
  await page.getByLabel("Plan row").selectOption({ index: 0 });
  await page.getByRole("button", { name: "Add to the plan" }).click();
  await file.setInputFiles(sample(1));
  await page.getByRole("button", { name: "Update existing plan" }).click();
  const missing = page.getByText(/CS 4500.*CS 4973 \(row missing\)/);
  await expect(missing).toBeVisible();
  await page.reload();
  await expect(missing).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Requirement" })).toHaveCount(0);
  await page.getByRole("listitem").filter({ has: missing }).getByRole("button", { name: "Remove substitution for CS 4500" }).press("Enter");
  await expect(missing).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Requirements", exact: true })).toBeFocused();
});

async function loadAudit(page: Page) {
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const heading = page.getByRole("heading", { name: "Substitutions, petitions, and waivers" });
  await expect(heading).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Loaded requirements" })).toHaveText("Loaded requirements for Computer Science, BSCS.");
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
  await page.getByLabel("Plan row").selectOption({ label: "CS 3200 · completed · 4 credits" });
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
    const { keys, suggest }: CourseFactsRequest = route.request().postDataJSON();
    const courses = keys.map((course) => ({
      id: `${course.subject} ${course.number}`,
      kind: "notFound",
      evidence: suggest && course.subject === "CS" && course.number === source ? {
        dependents: 2,
        suggestions: candidates.map((number) => ({
          course, candidate: { subject: "CS", number }, together: 2, total: 2,
        })),
      } : null,
    }));
    return route.fulfill({ json: { courses } });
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
