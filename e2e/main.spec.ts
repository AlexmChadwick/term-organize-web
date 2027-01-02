import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { textFromPDF } from "../src/lib/pdf-text";

const NOTICE = "Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.";

test("home, search, and a course page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(NOTICE)).toBeVisible();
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

test("recent searches retain a verified course found only in a downloaded term", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("term-organize.user.v1")) {
      localStorage.setItem("term-organize.user.v1", JSON.stringify({ preferences: { selectedTermCode: "202810" } }));
    }
  });
  await page.route("**/api/catalog/202810", (route) => route.fulfill({ json: {
    version: 1, term: { code: "202810", bannerDescription: "Fall 2027 Semester" },
    generatedAt: 1, sectionsUpdatedAt: 1, sections: [], attributes: [], campuses: [],
    subjects: [{ code: "ZXQ", name: "Example studies" }],
    courses: [{
      subject: "ZXQ", number: "1000", title: "Example studies", description: "", minCredits: 4, maxCredits: 4,
      attributes: [], prereqs: null, coreqs: null, postreqs: [], specialTopics: false, detailsLoaded: true,
    }],
  } }));
  await page.goto("/search");
  await expect(page.getByRole("button", { name: "Filters" })).toBeEnabled();
  const input = page.getByPlaceholder("fundies, orgo, CS 3000, 12345");
  await input.fill("ZXQ");
  await expect(page).toHaveURL(/\?q=ZXQ$/);
  await input.fill("zxq1000");
  await expect(page).toHaveURL(/\?q=zxq1000$/);
  await input.fill("");
  await expect(page).toHaveURL(/\/search$/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Filters" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "ZXQ 1000", exact: true })).toBeVisible({ timeout: 3000 });
  await expect(page.getByRole("button", { name: "ZXQ", exact: true })).toHaveCount(0);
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
  await expect(backup).toHaveAccessibleDescription(/omits student headers and source filenames/);
  const source = "https://github.com/AlexmChadwick/term-organize-web";
  await expect(page.getByRole("main").getByRole("link", { name: "Source code" })).toHaveAttribute("href", source);
  await page.goto("/legal");
  await expect(page.locator("p").filter({ hasText: "The complete corresponding source code" }).getByRole("link")).toHaveAttribute("href", source);
  await expect(page.getByText(NOTICE)).toBeVisible();
  await expect(page.getByRole("link", { name: "GNU Affero General Public License v3.0" })).toBeVisible();
});

test("schedule generator and natural-language preferences", async ({ page, request }) => {
  await page.goto("/schedule");
  await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /CS 3000 · Algorithms and Data/ }).click();
  await expect(page.getByRole("link", { name: "CS 3000" })).toBeVisible();
  await page.getByLabel("Describe the week").fill("no classes before 10am, Fridays off, prefer afternoons");
  await page.getByRole("button", { name: "Read that into preferences" }).click();
  await expect(page.getByText(/No classes before/)).toBeVisible();
  const worker = page.waitForEvent("worker");
  await page.getByRole("button", { name: "Generate schedules" }).click();
  const chunk = await request.head((await worker).url());
  expect(chunk.ok()).toBe(true);
  expect(chunk.headers()["content-security-policy"]).toContain("connect-src 'self'");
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

async function checkArchivedProgramRequest(page: Page) {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByLabel("Plan name").fill("Local example");
  await page.getByLabel("Catalog year").selectOption("2022");
  await page.getByRole("button", { name: "Load programs" }).click();
  // The program list request can still be reported here, so wait for the program page request.
  const program = page.getByRole("button", { name: "Computer Science, BSCS" });
  await expect(program).toBeVisible();
  const request = page.waitForRequest((sent) => {
    const url = new URL(sent.url());
    return url.pathname === "/api/catalog-site" && !url.searchParams.get("url")?.endsWith("/azindex/");
  });
  await program.click();
  const proxy = new URL((await request).url());
  expect(proxy.pathname).toBe("/api/catalog-site");
  expect([...proxy.searchParams]).toEqual([
    ["url", "https://catalog.northeastern.edu/archive/2022-2023/undergraduate/computer-information-science/computer-science/bscs/"],
  ]);
}

test("the privacy notice describes the program URL sent for an archived edition", async ({ page }) => {
  await checkArchivedProgramRequest(page);
  await page.goto("/legal");
  const notice = page.getByText("Course codes from your plans", { exact: false });
  await expect(notice).toContainText("Choosing a program sends its catalog page URL to this server", { timeout: 5000 });
  await expect(notice).toContainText("in memory");
  await expect(notice).toContainText("one week");
});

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
  await expect(page.getByRole("status").first()).toHaveText("Imported Audit plan 2.");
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

async function checkPlanDownload(page: Page, format: "PDF" | "text", name: string) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export " + format }).click();
  const downloaded = await pending;
  expect(downloaded.suggestedFilename()).toBe("degree-plan" + (format === "PDF" ? ".pdf" : ".txt"));
  const path = await downloaded.path();
  const bytes = await readFile(path);
  if (format === "PDF") {
    const doc = await PDFDocument.load(bytes);
    expect(doc.getTitle()).toBe("Degree Audit Plan");
    expect([doc.getTitle(), doc.getAuthor(), doc.getSubject(), doc.getKeywords(), doc.getCreator()].join()).not.toMatch(/ID-FIXTURE|TEST ONLY/);
  }
  const text = format === "PDF" ? await textFromPDF(bytes) : bytes.toString("utf8");
  expect(text).toContain(name);
  expect(text).not.toMatch(/Student|ID-FIXTURE|TEST ONLY/);
  return path;
}

test("keyboard import focuses the choices and announces the saved name, cancellation and errors", async ({ page }) => {
  // Keep interception active across repeated keyboard opens of the native picker.
  page.on("filechooser", async (picker) => {
    await picker.setFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("Plan Name: Sample") });
  });
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  const status = page.getByRole("status").first();
  const choices = page.getByRole("group", { name: "Import options" });
  const chooseSample = async () => {
    await expect(file).toBeFocused();
    await page.keyboard.press("Enter");
  };
  await expect(file).toBeEnabled();
  await page.getByRole("button", { name: "New plan" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("label").filter({ has: file })).toHaveCSS("outline-style", "solid");
  await chooseSample();
  await expect(status).toHaveText("Imported Sample.");
  await chooseSample();
  await expect(choices).toBeFocused();
  await expect(choices).toHaveAccessibleDescription(/Updating replaces its courses and keeps requirements/);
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
  await expect(page.getByLabel("Import PDF or text")).toBeEnabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: "ID-FIXTURE.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Sample\rStudentID: ID-FIXTURE\u2028Student: TEST ONLY\nCompleted Courses:\nCS 4973 (1 Hour) Seminar"),
  });
  await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
  const stored = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
  expect(JSON.parse(stored!).degreePlans).toMatchObject([{ name: "Sample" }]);
  expect(stored).not.toMatch(/TEST ONLY|ID-FIXTURE/);
  await checkPlanDownload(page, "PDF", "Sample");
  await checkPlanDownload(page, "text", "Sample");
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
    await expect(file).toBeEnabled();
    await file.setInputFiles(await columnPDF(label, gap));
    await expect(page.getByRole("status").first()).toHaveText("Imported Sample.");
    await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
    const stored = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
    expect(JSON.parse(stored!).degreePlans).toMatchObject([{ name: "Sample", program: "CS" }]);
    expect(stored).not.toMatch(/TEST ONLY|ID-FIXTURE/);
    await checkPlanDownload(page, "PDF", "Sample");
    await checkPlanDownload(page, "text", "Sample");

    await file.setInputFiles(gap === 0 ? await columnPDF(label, 4) : {
      name: "combined.txt", mimeType: "text/plain", buffer: Buffer.from(`Plan Name: Other ${label}: ID-FIXTURE`),
    });
    await expect(page.getByRole("status").first()).toHaveText(/each header on its own line/);
    await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
    expect(await page.evaluate(() => localStorage.getItem("term-organize.user.v1"))).toBe(stored);
  });
}

for (const label of ["NUID", "NU ID"]) {
  for (const format of ["text", "PDF"]) {
    test(`joined ${label} in ${format} leaves the saved plan unchanged`, async ({ page }) => {
      await page.goto("/degree");
      const file = page.getByLabel("Import PDF or text");
      await expect(file).toBeEnabled();
      await file.setInputFiles({ name: "original.txt", mimeType: "text/plain", buffer: Buffer.from("Plan Name: Original") });
      const status = page.getByRole("status").first();
      await expect(status).toHaveText("Imported Original.");
      const stored = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
      expect(JSON.parse(stored!).degreePlans).toMatchObject([{ name: "Original" }]);
      const line = `Plan Name: Sample${label}: 1234`;
      if (format === "PDF") {
        const doc = await PDFDocument.create();
        doc.addPage().drawText(line);
        await file.setInputFiles({ name: "combined.pdf", mimeType: "application/pdf", buffer: Buffer.from(await doc.save()) });
      } else {
        await file.setInputFiles({ name: "combined.txt", mimeType: "text/plain", buffer: Buffer.from(line) });
      }
      await expect(status).toHaveText("Could not separate student details. Import text with each header on its own line.");
      await expect(page.getByLabel("Plan name")).toHaveValue("Original");
      expect(await page.evaluate(() => localStorage.getItem("term-organize.user.v1"))).toBe(stored);
    });
  }
}

test("an old ID link opens the missing page without refreshing a course", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/banner/course?*", (route) => {
    requests.push(route.request().method());
    return route.fulfill({ status: 400, json: {} });
  });
  await page.goto("/course/202730/NUID/1234");
  await expect(page.getByRole("heading", { name: "That page is not in the catalog." })).toBeVisible();
  expect(requests).toEqual([]);
});

test("View Plan keeps an ID row unlinked immediately and after reload", async ({ page }) => {
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  await expect(file).toBeEnabled();
  await file.setInputFiles({
    name: "orientation.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Sample\nSpring 2027 (4 Hours)\nNUID 1234 (4.0 Hours) Orientation"),
  });
  const checkRow = async () => {
    await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
    await expect(page.getByRole("link", { name: "NUID 1234" })).toHaveCount(0);
    await expect(page.getByLabel("Title for Course", { exact: true })).toHaveValue("Orientation");
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
    expect(stored.degreePlans[0].terms[0].courses[0]).toMatchObject({ key: null, label: "Course" });
  };
  await checkRow();
  await page.reload();
  await checkRow();
});

test("a degree plan name can be cleared and retyped one character at a time", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const name = page.getByLabel("Plan name");
  await name.press("ControlOrMeta+a");
  await name.press("Backspace");
  expect(await name.inputValue()).toBe("");
  await name.pressSequentially("Audit");
  await expect(name).toHaveValue("Audit");
  await name.press("Tab");
  await page.reload();
  await expect(name).toHaveValue("Audit");
});

test("a cleared degree plan name stays blank across saves and has a readable plan button", async ({ page }) => {
  await page.goto("/degree");
  const create = page.getByRole("button", { name: "New plan" });
  await create.click();
  const name = page.getByLabel("Plan name");
  await name.press("ControlOrMeta+a");
  await name.press("Backspace");
  await name.press("Tab");
  expect(await name.inputValue()).toBe("");
  await page.reload();
  await expect(name).toHaveValue("");
  await create.click();
  await expect(name).toHaveValue("My degree plan");
  await page.getByRole("button", { name: "Degree Plan", exact: true }).click();
  await expect(name).toHaveValue("");
});

test("Enter saves a plan name", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const name = page.getByLabel("Plan name");
  await name.fill("Audit");
  await name.press("Enter");
  await page.reload();
  await expect(name).toHaveValue("Audit");
});

test("clicking a control below a private plan name still works", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const name = page.getByLabel("Plan name");
  await name.fill("NUID 1234");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export text" }).click();
  await pending;
  await expect(name).toHaveValue("NUID 1234");
  await expect(page.getByRole("status").filter({ hasText: "Plan name looks personal" })).toBeVisible();
});

/** Find a field's warning region and keep its node for identity checks. */
async function warningFor(field: Locator) {
  const region = field.page().locator(`[id="${await field.getAttribute("id")}-warning"]`);
  await expect(region).toHaveAttribute("role", "status");
  await expect(region).toHaveText("");
  const node = await region.elementHandle();
  return { region, sameNode: () => region.evaluate((now, before) => now === before, node) };
}

async function countAnnouncements(region: Locator) {
  await region.evaluate((node) => {
    node.setAttribute("data-additions", "0");
    new MutationObserver((records) => {
      const added = records.filter((record) => record.addedNodes.length).length;
      node.setAttribute("data-additions", String(Number(node.getAttribute("data-additions")) + added));
    }).observe(node, { childList: true, subtree: true });
  });
}

test("plan field warnings fill a status that is already mounted", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const name = page.getByLabel("Plan name");
  const warning = await warningFor(name);
  await name.fill("NUID 1234");
  await expect(warning.region).toContainText("looks personal");
  const text = await warning.region.textContent();
  await name.blur();
  await expect(warning.region).toHaveText(text!);
  expect(await warning.sameNode()).toBe(true);
  await name.fill("Audit");
  await expect(warning.region).toHaveText("");
  expect(await warning.sameNode()).toBe(true);
});

test("a plan field warning leaves the field beside it in place", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const name = page.getByLabel("Plan name");
  const program = page.getByLabel("Program code");
  for (const [edited, neighbor] of [[name, program], [program, name]]) {
    const original = await edited.inputValue();
    // Measure from the edited field because the browser can scroll to hide a shift.
    const layout = async () => {
      const field = (await edited.boundingBox())!;
      const beside = (await neighbor.boundingBox())!;
      return [beside.x - field.x, beside.y - field.y, beside.width, beside.height].map(Math.round);
    };
    const before = await layout();
    expect(before[1]).toBe(0);
    await edited.fill("NUID 1234");
    await expect(page.getByRole("status").filter({ hasText: "looks personal" })).toBeVisible();
    expect(await layout()).toEqual(before);
    await edited.fill(original);
    await expect(page.getByRole("status").filter({ hasText: "looks personal" })).toHaveCount(0);
    expect(await layout()).toEqual(before);
  }
});

test("a rejected substitution note fills a mounted status and returns focus on each attempt", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const note = page.getByLabel("Note", { exact: true });
  const warning = await warningFor(note);
  await countAnnouncements(warning.region);
  await note.fill("Approved by test@example.invalid");
  for (const attempt of ["1", "2"]) {
    await page.getByRole("button", { name: "Add to the plan" }).click();
    await expect(warning.region).toHaveText("This entry was not saved because it looks personal. Edit it and try again.");
    await expect(warning.region).toHaveAttribute("data-additions", attempt);
    await expect(note).toBeFocused();
  }
  expect(await warning.sameNode()).toBe(true);
});

test("a rejected professor name fills a mounted status on each attempt", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /CS 3000 · Algorithms and Data/ }).click();
  const field = page.getByLabel("Prefer these professors");
  const warning = await warningFor(field);
  await countAnnouncements(warning.region);
  await field.fill("test@example.invalid");
  for (const attempt of ["1", "2"]) {
    await field.press("Enter");
    await expect(warning.region).toHaveText("This entry was not saved because it looks personal. Edit it and try again.");
    await expect(warning.region).toHaveAttribute("data-additions", attempt);
  }
  expect(await warning.sameNode()).toBe(true);
});

/** Makes every save of the planner fail until the returned function is called. */
async function fillStorage(page: Page) {
  await page.evaluate(() => {
    const original = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (key, value) => {
      if (key === "term-organize.user.v1" && document.documentElement.dataset.storage !== "free") {
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original(key, value);
    };
  });
  return () => page.evaluate(() => { document.documentElement.dataset.storage = "free"; });
}

test("a substitution note that cannot be saved stays in the form with a message", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const note = page.getByLabel("Note", { exact: true });
  const warning = await warningFor(note);
  await countAnnouncements(warning.region);
  const freeStorage = await fillStorage(page);
  await note.fill("Approved by the advisor");
  for (const attempt of ["1", "2"]) {
    await page.getByRole("button", { name: "Add to the plan" }).click();
    await expect(warning.region).toHaveText("This change was not saved.", { timeout: 5_000 });
    await expect(warning.region).toHaveAttribute("data-additions", attempt);
    await expect(note).toHaveValue("Approved by the advisor");
  }
  expect(await warning.sameNode()).toBe(true);
  await freeStorage();
  await page.getByRole("button", { name: "Add to the plan" }).click();
  await expect(note).toHaveValue("");
  await expect(warning.region).toHaveText("");
});

test("a professor change that cannot be saved says so and keeps the typed name", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /CS 3000 · Algorithms and Data/ }).click();
  const field = page.getByLabel("Prefer these professors");
  const warning = await warningFor(field);
  await field.fill("Ada Lovelace");
  await field.press("Enter");
  const chip = page.getByRole("button", { name: "Ada Lovelace ×" });
  await expect(chip).toBeVisible();
  const freeStorage = await fillStorage(page);

  await field.fill("Alan Turing");
  await field.press("Enter");
  await expect(warning.region).toHaveText("This change was not saved.", { timeout: 5_000 });
  await expect(field).toHaveValue("Alan Turing");

  await field.fill("");
  await expect(warning.region).toHaveText("");
  await chip.click();
  await expect(warning.region).toHaveText("This change was not saved.", { timeout: 5_000 });
  await expect(chip).toBeVisible();

  await freeStorage();
  await chip.click();
  await expect(chip).toHaveCount(0);
  await expect(warning.region).toHaveText("");
});

test("Check now still reports seat alerts when the results cannot be saved", async ({ page }) => {
  await page.route("**/api/banner/watch", (route) => route.fulfill({
    json: {
      sections: [{
        crn: "12345", subject: "CS", number: "3000", title: "Algorithms and Data", sectionNumber: "01",
        partOfTerm: "1", seatCapacity: 30, seatsRemaining: 5, enrollment: 25, waitlistCapacity: 0,
        waitlistCount: 0, waitlistRemaining: 0, classType: "Lecture", honors: false, campus: "Boston",
        meetings: [], crossListCRNs: [], attributes: [], restrictions: null,
      }],
    },
  }));
  // Seed before the app loads, so its first save cannot overwrite the watch.
  await page.addInitScript(() => localStorage.setItem("term-organize.user.v1", JSON.stringify({
    preferences: { selectedTermCode: "202710" },
    watchlist: [{
      termCode: "202710", crn: "12345", courseKey: { subject: "CS", number: "3000" }, courseTitle: "Algorithms and Data",
      sectionLabel: "CS 3000 01", addedAt: 1, seatCapacity: 30, lastSeatsRemaining: 0, lastWaitlistRemaining: 0, notifyOnWaitlist: false,
    }],
  })));
  await page.goto("/watchlist");
  await expect(page.getByRole("link", { name: "CS 3000 · CRN 12345" })).toBeVisible();
  await fillStorage(page);
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByRole("status", { name: "Seat check" })).toHaveText("1 seat alert. These results could not be saved.", { timeout: 5_000 });
});

test("one click selects a day below a private blocked time name", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Add blocked time" }).click();
  const name = page.getByLabel("Blocked time name");
  await name.fill("NUID 1234");
  const day = page.getByRole("button", { name: "Mon", exact: true });
  // Measure from the field because the browser can scroll to hide a shift.
  const distance = async () => Math.round((await day.boundingBox())!.y - (await name.boundingBox())!.y);
  const before = await distance();
  await name.blur();
  expect(await distance()).toBe(before);
  await name.focus();
  await name.fill("NUID 12345");
  await day.click();
  await expect(page.getByRole("button", { name: "Mon blocked" })).toBeVisible({ timeout: 5_000 });
  await expect(name).toHaveValue("NUID 12345");
});

async function importCourseRows(page: Page) {
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  await expect(file).toBeEnabled();
  await file.setInputFiles({
    name: "sample.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Sample\nCompleted Courses:\nCS 3000 (4 Hours) Algorithms\nCS 4500 (4 Hours) Software\nElective (4 Hours) Workshop"),
  });
  const title = page.getByLabel("Title for Elective");
  await expect(title).toHaveValue("Workshop");
  const rows = page.getByRole("listitem").filter({ has: page.getByLabel(/^Title for/) });
  await expect(rows).toHaveCount(3);
  return { title, rows };
}

test("course rows without a warning stay compact and aligned", async ({ page }) => {
  const { rows } = await importCourseRows(page);
  const layout = await rows.evaluateAll((items) => items.map((item) => {
    const box = (node: Element) => node.getBoundingClientRect();
    const middle = (rect: DOMRect) => rect.top + rect.height / 2;
    const field = box(item.querySelector('input[id]')!);
    const controls = [...item.querySelectorAll("a, span.font-semibold, input, button")].map(box);
    const sameLine = controls.filter((rect) => rect.top < field.bottom && rect.bottom > field.top);
    return {
      blank: box(item).bottom - Math.max(...controls.map((rect) => rect.bottom)),
      offset: Math.max(...sameLine.map((rect) => Math.abs(middle(rect) - middle(field)))),
    };
  }));
  for (const row of layout) {
    expect(row.blank).toBeLessThanOrEqual(2);
    expect(row.offset).toBeLessThanOrEqual(2);
  }
});

for (const [kind, edited] of [["private", "NUID 12345"], ["corrected", "Workshop"]]) test(`one click removes a course beside a ${kind} title`, async ({ page }) => {
  const { title, rows } = await importCourseRows(page);
  const row = rows.filter({ has: title });
  const remove = row.getByRole("button", { name: "Remove" });
  const positions = () => row.evaluate((item) => {
    const top = item.getBoundingClientRect().top;
    return [...item.querySelectorAll("input, button")].map((node) => {
      const rect = node.getBoundingClientRect();
      return [rect.x, rect.y - top, rect.width].map(Math.round);
    });
  });
  await title.fill("NUID 1234");
  await expect(row.getByText(/looks personal/)).toBeVisible();
  const before = await positions();
  await title.blur();
  await expect(title).toHaveValue("NUID 1234");
  expect(await positions()).toEqual(before);
  await title.fill(edited);
  await remove.click();
  await expect(title).toHaveCount(0, { timeout: 5_000 });
  await expect(rows).toHaveCount(2);
});

test("private plan names and program codes stay editable and out of saved data", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  const name = page.getByLabel("Plan name");
  const program = page.getByLabel("Program code");
  await name.fill("NUID 1234");
  await program.fill("NUID 5678");
  await program.blur();
  expect(await name.inputValue()).toBe("NUID 1234");
  expect(await program.inputValue()).toBe("NUID 5678");
  const warnings = page.getByRole("status").filter({ hasText: "looks personal" });
  await expect(warnings.filter({ hasText: "Plan name" })).toBeVisible();
  await expect(warnings.filter({ hasText: "Program code" })).toBeVisible();
  await page.reload();
  await expect(name).toHaveValue("Degree Plan");
  await expect(program).toHaveValue("");
});

test("a rejected schedule name keeps a labeled plan button", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /CS 3000 · Algorithms and Data/ }).click();
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: "My schedule", exact: true }).click();
  const name = page.getByLabel("Plan name");
  await name.fill("NUID 1234");
  await name.blur();
  await expect(page.getByRole("button", { name: "My schedule", exact: true })).toBeVisible();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
  expect(stored.plans.some((plan: { name: string }) => plan.name === "")).toBe(true);
  expect(JSON.stringify(stored)).not.toContain("NUID 1234");
  await page.goto("/");
  const summary = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your schedule" }) });
  await expect(summary).toContainText("CS 3000");
  await expect(summary.getByText("My schedule", { exact: true })).toBeVisible();
});

test("the unsaved text notice covers no controls and keeps its space after a correction", async ({ page }) => {
  await page.goto("/schedule");
  const name = page.getByLabel("Plan name");
  await page.getByRole("button", { name: "New plan" }).click();
  await expect(name).toHaveCount(1);
  await name.fill("NUID 1234");
  await name.blur();
  const notice = page.getByRole("alert").filter({ hasText: "excluded from saves" });
  await expect(notice).toBeVisible();

  await page.evaluate(() => window.scrollTo(0, 0));
  const button = page.getByRole("button", { name: "New plan" });
  const savedPlans = () => page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans.length);
  const count = await savedPlans();
  const top = (await button.boundingBox())!;
  // The old overlay covered only the upper half of this button on desktop.
  await page.mouse.click(top.x + top.width / 2, top.y + 6);
  await expect.poll(savedPlans, { timeout: 5_000 }).toBe(count + 1);

  await name.fill("NUID 1234");
  await name.blur();
  await expect(notice).toBeVisible();
  await name.fill("Morning");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const link = page.getByRole("link", { name: "About and license" });
  const before = (await link.boundingBox())!;
  await name.evaluate((field) => field.blur());
  await expect(notice).toHaveCount(0);
  expect(Math.round((await link.boundingBox())!.y)).toBe(Math.round(before.y));
  await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
  await expect(page).toHaveURL(/\/legal$/);
});

test("correcting a rejected title and clicking Export text downloads the plan", async ({ page }) => {
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  await expect(file).toBeEnabled();
  await file.setInputFiles({
    name: "sample.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Sample\nCompleted Courses:\nElective (4 Hours) Workshop"),
  });
  const title = page.getByLabel("Title for Elective");
  await expect(title).toHaveValue("Workshop");
  await title.fill("Workshop test@example.invalid notes");
  await title.blur();
  await expect(page.getByRole("alert").filter({ hasText: "excluded from saves" })).toBeVisible();
  await title.fill("Studio");
  const button = page.getByRole("button", { name: "Export text" });
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  expect(box).toBeTruthy();
  const pending = page.waitForEvent("download");
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await pending;
  await expect(title).toHaveValue("Studio");
});

test("a failed save keeps the draft and says so without moving the control being clicked", async ({ page, hasTouch }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.evaluate(() => {
    const original = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (key, value) => {
      if (key === "term-organize.user.v1" && document.documentElement.dataset.storage !== "free") {
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original(key, value);
    };
  });
  const name = page.getByLabel("Plan name");
  const failure = page.getByRole("status").filter({ hasText: "This change was not saved." });
  const button = page.getByRole("button", { name: "Export text" });
  const edge = async (side: "top" | "bottom") => {
    const box = (await button.boundingBox())!;
    return [box.x + box.width / 2, side === "top" ? box.y + 4 : box.y + box.height - 4] as const;
  };

  await name.fill("Audit");
  await name.press("Tab");
  await expect(failure).toBeVisible();
  await expect(name).toHaveValue("Audit");

  // Press near the edge that would leave the pointer if the message moved the button.
  await name.fill("Audit by mouse");
  await expect(failure).toHaveCount(0);
  await button.scrollIntoViewIfNeeded();
  let download = page.waitForEvent("download", { timeout: 5_000 });
  await page.mouse.click(...await edge("top"), { delay: 100 });
  await download;
  await expect(failure).toBeVisible();
  await expect(name).toHaveValue("Audit by mouse");

  if (hasTouch) {
    await name.fill("Audit by touch");
    await expect(failure).toHaveCount(0);
    await button.scrollIntoViewIfNeeded();
    download = page.waitForEvent("download", { timeout: 5_000 });
    await page.touchscreen.tap(...await edge("top"));
    await download;
    await expect(failure).toBeVisible();
  }

  // Saving the same draft later removes the message, which must not move the button either.
  await page.evaluate(() => { document.documentElement.dataset.storage = "free"; });
  await name.focus();
  await button.scrollIntoViewIfNeeded();
  download = page.waitForEvent("download", { timeout: 5_000 });
  await page.mouse.click(...await edge("bottom"), { delay: 100 });
  await download;
  await expect(failure).toHaveCount(0);
});

test("a failed save is shown after a press that never reports a pointer release", async ({ page }) => {
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.evaluate(() => {
    const original = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (key, value) => {
      if (key === "term-organize.user.v1") throw new DOMException("quota", "QuotaExceededError");
      return original(key, value);
    };
  });
  const name = page.getByLabel("Plan name");
  const failure = page.getByRole("status").filter({ hasText: "This change was not saved." });

  // Chrome on Linux sends pointerdown and contextmenu but no pointerup when a context menu opens.
  await name.fill("Audit");
  await name.dispatchEvent("pointerdown");
  await name.dispatchEvent("contextmenu");
  await name.press("Tab");
  await expect(failure).toBeVisible();

  // Right-clicking another control blurs the field first, so the waiting message must still arrive.
  await name.fill("Audit two");
  await expect(failure).toHaveCount(0);
  await name.dispatchEvent("pointerdown");
  await name.evaluate((field) => (field as HTMLInputElement).blur());
  await page.getByRole("button", { name: "Export text" }).dispatchEvent("contextmenu");
  await expect(failure).toBeVisible();

  // A key press also ends a press whose release was lost.
  await name.fill("Audit three");
  await expect(failure).toHaveCount(0);
  await name.dispatchEvent("pointerdown");
  await name.press("Enter");
  await expect(failure).toBeVisible();
});

test("a save that succeeds during the same press leaves no failure message", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Add blocked time" }).click();
  await page.evaluate(() => {
    const original = localStorage.setItem.bind(localStorage);
    let failures = 1;
    localStorage.setItem = (key, value) => {
      if (key === "term-organize.user.v1" && failures-- > 0) throw new DOMException("quota", "QuotaExceededError");
      return original(key, value);
    };
  });
  const name = page.getByLabel("Blocked time name");
  await name.fill("Practice");
  await page.getByRole("button", { name: "Club meeting" }).click({ delay: 100 });
  await expect(name).toHaveValue("Club meeting");
  // Let any message held back during the press arrive before checking for it.
  await page.waitForTimeout(200);
  await expect(page.getByText("This change was not saved.")).toHaveCount(0);
});

test("a filtered course title stays editable with a warning until corrected", async ({ page }) => {
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  await expect(file).toBeEnabled();
  await file.setInputFiles({
    name: "sample.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Sample\nCompleted Courses:\nElective (4 Hours) Workshop"),
  });
  const title = page.getByLabel("Title for Elective");
  await expect(title).toHaveValue("Workshop");
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).degreePlans[0].completed[0].title);
  const draft = "Workshop test@example.invalid notes";
  await title.press("End");
  await title.pressSequentially(" test@example.in");
  const notice = page.getByRole("status").filter({ hasText: "looks personal" });
  await expect(notice).toBeVisible({ timeout: 3000 });
  await title.pressSequentially("valid notes");
  expect(await title.inputValue()).toBe(draft);
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText("example.invalid");
  expect(await saved()).toBe("Workshop");
  await title.press("Tab");
  const warning = page.getByRole("status").filter({ hasText: "Title for Elective looks personal" });
  await expect(warning).toBeVisible();
  await expect(warning).not.toContainText("example.invalid");
  await expect(title).toHaveValue(draft);
  expect(await saved()).toBe("");
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export text" }).click();
  expect(await readFile(await (await pending).path(), "utf8")).not.toContain("example.invalid");
  await title.press("End");
  await title.pressSequentially(" continued");
  await expect(title).toHaveValue(draft + " continued");
  await expect(warning).toBeVisible();
  await title.fill("Studio");
  await title.blur();
  await expect(warning).toHaveCount(0);
  await page.reload();
  await expect(title).toHaveValue("Studio");
});

test("a private substitution note stays in the form and is not saved", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  const note = page.getByLabel("Note", { exact: true });
  const draft = "Approved by jane.doe@northeastern.edu";
  await note.fill(draft);
  await page.getByRole("button", { name: "Add to the plan" }).click();
  await expect(note).toHaveValue(draft);
  await expect(page.getByRole("status").filter({ hasText: "This entry was not saved because it looks personal." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Saved requirement changes" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("term-organize.user.v1"))).not.toContain("jane.doe@northeastern.edu");
});

test("a private professor name stays in the field and does not add a blank chip", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /CS 3000 · Algorithms and Data/ }).click();
  const field = page.getByLabel("Prefer these professors");
  const draft = "jane.doe@northeastern.edu";
  await field.fill(draft);
  await field.press("Enter");
  await expect(field).toHaveValue(draft);
  await expect(page.getByRole("status").filter({ hasText: "This entry was not saved because it looks personal." })).toBeVisible();
  await expect(page.locator("button.chip").filter({ hasText: "×" })).toHaveCount(0);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!));
  expect(stored.plans[0].preferences.preferredInstructors).toEqual([]);
  expect(JSON.stringify(stored)).not.toContain("jane.doe@northeastern.edu");
});

test("schedule names and blocked time labels keep drafts until corrected", async ({ page }) => {
  await page.goto("/schedule");
  await expect(page.getByText(/Nothing to export\. Choose a section/)).toBeVisible();
  const name = page.getByLabel("Plan name");
  await name.fill("");
  expect(await name.inputValue()).toBe("");
  await name.pressSequentially("Morning");
  await page.getByRole("button", { name: "Add blocked time" }).click();
  const label = page.getByLabel("Blocked time name");
  await label.pressSequentially("NUID 1234 meeting");
  await label.blur();
  expect(await label.inputValue()).toBe("NUID 1234 meeting");
  const warning = page.getByRole("status").filter({ hasText: "Blocked time name looks personal" });
  await expect(warning).toBeVisible();
  await page.reload();
  await expect(name).toHaveValue("Morning");
  await expect(label).toHaveValue("");
  await label.fill("NUID 1234");
  await label.blur();
  await expect(warning).toBeVisible();
  await page.getByRole("button", { name: "Club meeting" }).click();
  await expect(label).toHaveValue("Club meeting");
  await expect(warning).toHaveCount(0);
  await page.reload();
  await expect(label).toHaveValue("Club meeting");
});

test("course lookups send only catalog keys and flags after import, reload and update", async ({ page }) => {
  const requests: unknown[] = [];
  await page.route("**/api/banner/course-info", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  await page.goto("/degree");
  await expect(page.getByLabel("Import PDF or text")).toBeEnabled();
  const upload = async (number: string) => {
    await page.getByLabel("Import PDF or text").setInputFiles({
      name: "private.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(`Plan Name: Private\nStudent: TEST ONLY\nStudentID: ID-FIXTURE\nCompleted Courses:\nCS ${number} (4 Hours) Local title`),
    });
  };
  const checkLookup = async (count: number, number: string) => {
    await expect(page.getByLabel("Plan name")).toHaveValue("Private");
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

test("student details stay out of repeated imports, updates and exports", async ({ page }) => {
  await page.goto("/degree");
  const file = page.locator('input[type="file"]');
  const sample = {
    name: "fixture.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Privacy\nStudent: TEST ONLY\nStudentID: ID-FIXTURE\nCompleted Courses:\nCS 4973 (1 Hour) Seminar"),
  };
  await expect(file).toBeEnabled();
  await file.setInputFiles(sample);
  await expect(page.getByLabel("Plan name")).toHaveValue("Privacy");
  await expect(page.getByLabel(/student name and ID/i)).toHaveCount(0);
  const pdf = await checkPlanDownload(page, "PDF", "Privacy");
  await checkPlanDownload(page, "text", "Privacy");
  await file.setInputFiles(pdf);
  await page.getByRole("button", { name: "Update existing plan" }).click();
  await expect(page.getByRole("status").first()).toHaveText("Imported Privacy.");
  await checkPlanDownload(page, "PDF", "Privacy");
  await checkPlanDownload(page, "text", "Privacy");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/TEST ONLY|ID-FIXTURE/);
});

test("an unsupported glyph explains the text option without disclosing student headers", async ({ page }) => {
  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await page.goto("/degree");
  const file = page.getByLabel("Import PDF or text");
  await expect(file).toBeEnabled();
  await file.setInputFiles({
    name: "glyph.txt", mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Glyph \u738b\nStudent: TEST ONLY \u738b\nStudentID: ID-FIXTURE"),
  });
  await page.getByRole("button", { name: "Export PDF" }).click();
  const status = page.getByRole("status").first();
  await expect(status).toHaveText(/PDF font.*Export text/);
  await expect(status).not.toContainText(/TEST ONLY|ID-FIXTURE|\u738b/);
  expect(downloads).toEqual([]);
  await checkPlanDownload(page, "text", "Glyph \u738b");
  await page.getByLabel("Plan name").fill("Glyph");
  await checkPlanDownload(page, "PDF", "Glyph");
  await expect(status).toHaveText("PDF export started.");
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
  await expect(file).toBeEnabled();
  await file.setInputFiles(sample("CS 3000"));
  await expect(page.getByLabel("Plan name")).toHaveValue("Sample");
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await expect(page.getByText(/Reading Computer Science/)).toBeVisible();
  await file.setInputFiles(sample("CS 4500"));
  await page.getByRole("button", { name: "Update existing plan" }).click();
  gate.resolve();
  await expect(page.getByRole("heading", { name: "Substitutions, petitions, and waivers" })).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 4500" })).toBeVisible();
  await expect(page.getByRole("link", { name: "CS 3000" })).toHaveCount(0);
  const saved = await page.evaluate(() => localStorage.getItem("term-organize.user.v1"));
  expect(saved).not.toMatch(/TEST ONLY|ID-FIXTURE/);
  expect(JSON.parse(saved!).degreePlans).toMatchObject([{
    program: "CS", catalogProgramTitle: "Computer Science, BSCS", completed: [{ label: "CS 4500" }],
  }]);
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
  await expect(file).toBeEnabled();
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
  await expect(page.getByRole("button", { name: "Remove Count a course · CS 4500 · " + copy, exact: true })).toBeVisible();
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
  await expect(file).toBeEnabled();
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
  await page.getByRole("listitem").filter({ has: missing }).getByRole("button", { name: "Remove" }).click();
  await expect(missing).toHaveCount(0);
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
  await page.getByLabel("Plan row").selectOption({ label: "CS 3200 · completed · 4 credits" });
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
  await waiver.getByRole("button", { name: "Remove Waiver · CS 4500", exact: true }).click();
  await expect(software).toContainText("missing");
  await expect(algorithms).toContainText("complete");
  await substitution.getByRole("button", { name: "Remove Count a course · CS 3000 · CS 3200 · completed · 4 credits", exact: true }).click();
  await expect(algorithms).toContainText("missing");
  await expect(algorithms).not.toContainText("CS 3200");
  await expect(page.getByRole("link", { name: "CS 3200" })).toBeVisible();
});

test("a declared equivalent outside 80 plan rows is sent as a code and the last lookup can be retried", async ({ page }) => {
  const keys = Array.from({ length: 80 }, (_, i) => ({ subject: "TEST", number: String(4000 + i) }));
  const target = { subject: "TEST", number: "5000" };
  const courses = keys.map((key) => ({
    id: key.number, key, label: `TEST ${key.number}`, credits: 4, title: "Local title",
  }));
  const plan = {
    id: "audit", name: "Local plan", isPrimary: true, createdAt: 1, updatedAt: 2,
    completed: courses.slice(0, 79), terms: [{ id: "fall", year: 2026, season: "fall", courses: courses.slice(79) }],
    substitutions: [], courseEquivalences: [{ id: "pair", course: keys[0], countsAs: target, note: "Local note" }],
  };
  await page.addInitScript((plan) => {
    localStorage.setItem("term-organize.user.v1", JSON.stringify({ version: 1, degreePlans: [plan] }));
  }, plan);
  const requests: unknown[] = [];
  await page.route("**/api/banner/course-info", async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    // A successful HTTP response can still omit a course.
    const ids = requests.length === 2 ? [] : body.keys.map(({ number }: { number: string }) => `TEST ${number}`);
    await route.fulfill({ json: {
      courses: ids.map((id: string) => id === "TEST 4079"
        ? { id, kind: "found", info: { prerequisites: { s: "TEST", n: "1000" } } }
        : { id, kind: "notFound" }),
      attributes: ids.map((id: string) => ({ id, type: "found", codes: ["ND"] })),
    } });
  });
  await page.goto("/degree");
  const flags = { attributes: true, suggest: true };
  const last = { ...flags, keys: [keys[79]] };
  await expect.poll(() => requests).toEqual([
    { ...flags, keys: [keys[0], target, ...keys.slice(1, 79)] }, last,
  ]);
  const retry = page.getByRole("button", { name: "Retry course lookups" });
  await retry.click();
  await expect(page.getByText("TEST 4079 is missing TEST 1000")).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toEqual(last);
});

test("same-rule petitions identify replacement courses and duplicate changes by copy", async ({ page }) => {
  await mockAuditCatalog(page);
  await page.goto("/degree");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: "Load programs" }).click();
  await page.getByRole("button", { name: "Computer Science, BSCS" }).click();
  await page.getByRole("combobox", { name: "Requirement" }).selectOption({ label: "CS 4500" });
  const change = page.getByRole("combobox", { name: "Change" });
  const add = page.getByRole("button", { name: "Add to the plan" });
  const remove = (target: string) => page.getByRole("button", { name: "Remove " + target, exact: true });
  await change.selectOption("replace");
  const courses = page.getByLabel("Courses", { exact: true });
  for (const value of ["CS 3000, CS 3200", "CS 4973"]) {
    await courses.fill(value);
    await add.click();
  }
  const first = remove("Petition · CS 4500 · CS 3000, CS 3200");
  const second = remove("Petition · CS 4500 · CS 4973");
  await expect(first).toBeVisible();
  await second.click();
  await expect(second).toHaveCount(0);
  await courses.fill("CS 3000, CS 3200");
  await add.click();
  await expect(remove("Petition · CS 4500 · CS 3000, CS 3200 · copy 1")).toBeVisible();
  await remove("Petition · CS 4500 · CS 3000, CS 3200 · copy 2").click();
  await change.selectOption("waive");
  await add.click();
  await add.click();
  await expect(remove("Waiver · CS 4500 · copy 1")).toBeVisible();
  await remove("Waiver · CS 4500 · copy 2").click();
  await page.reload();
  await expect(first).toBeVisible();
  await expect(second).toHaveCount(0);
  await expect(remove("Waiver · CS 4500")).toBeVisible();
});

test("Privacy explains the selected program URL and the server's catalog page cache", async ({ page }) => {
  await checkArchivedProgramRequest(page);
  await page.goto("/privacy");
  const disclosure = page.getByRole("main");
  await expect(disclosure).toContainText("catalog page URL to this server");
  await expect(disclosure).toContainText("selected program path and the catalog edition");
  await expect(disclosure).toContainText("caches it in memory by URL. It reuses a cached page for up to one week");
});
