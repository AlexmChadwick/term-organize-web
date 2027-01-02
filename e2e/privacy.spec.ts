import type { UserData } from "../src/lib/user";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const storageKey = "term-organize.user.v1";
const sensitive = /privacyfixture|000000000|example\.invalid|studentname|studentid|importedfrom/i;

function observe(page: Page) {
  const messages: string[] = [];
  page.on("console", (message) => messages.push(message.text()));
  page.on("pageerror", (error) => messages.push(error.message));
  page.on("request", (request) => {
    messages.push(request.url(), request.headers().referer ?? "", request.postData() ?? "");
  });
  return messages;
}

async function downloadText(page: Page, label: string) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: label, exact: true }).click();
  const file = await pending;
  expect(file.suggestedFilename()).not.toMatch(sensitive);
  return readFile(await file.path(), "utf8");
}

test("home and live search keep free text local and retain shareable catalog links", async ({ page }) => {
  const observed = observe(page);
  await page.goto("/");
  await page.waitForFunction((key) => localStorage.getItem(key) != null, storageKey);
  const query = "privacyfixture@example.invalid";
  await page.getByLabel("Search courses").fill(query);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const input = page.getByPlaceholder("fundies, orgo, CS 3000, 12345");
  await expect(input).toHaveValue(query);
  await expect(page).toHaveURL(/\/search$/);
  await input.fill("CS 3000");
  await expect(page).toHaveURL(/\/search\?q=CS%203000$/);
  await input.fill("PrivacyFixture 000000000");
  await expect(page).toHaveURL(/\/search$/);
  await expect(input).toHaveValue("PrivacyFixture 000000000");
  await input.fill("linear algebra");
  await expect(page.getByRole("grid", { name: "Search results" })).toContainText(/linear algebra/i);
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  expect(storage).toContain("CS 3000");
  expect(storage).not.toMatch(sensitive);
  expect(observed.join("\n")).not.toMatch(sensitive);
});

test("Back from a course restores the free-text search and results in this tab only", async ({ page }) => {
  await page.goto("/search?q=CS%203000");
  const input = page.getByPlaceholder("fundies, orgo, CS 3000, 12345");
  const results = page.getByRole("grid", { name: "Search results" });
  const result = results.getByRole("row").filter({ hasText: /linear algebra/i }).first().getByRole("link");
  const query = "linear algebra";
  const checkPrivacy = async () => {
    await expect(page).toHaveURL(/\/search$/);
    const saved = await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]));
    expect(saved).not.toMatch(/linear(?: |%20|\+)algebra/i);
  };

  await expect(input).toHaveValue("CS 3000");
  await expect(page).toHaveURL(/\/search\?q=CS%203000$/);
  await input.fill(query);
  await expect(result).toBeVisible();
  const course = await result.getAttribute("href");
  await checkPrivacy();
  await result.click();
  await expect(page).toHaveURL(course!);
  await expect(page.getByRole("heading", { level: 1, name: /linear algebra/i })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/search$/);
  await expect(input).toHaveValue(query);
  await expect(result).toHaveAttribute("href", course!);
  await checkPrivacy();

  await page.reload();
  await expect(input).toHaveValue("");
  await expect(results).toHaveCount(0);
});

test("audit headers stay out of course requests, logs, local storage and downloads", async ({ page }) => {
  const observed = observe(page);
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: { courses: [] } }));
  await page.goto("/degree");
  await page.waitForFunction((key) => localStorage.getItem(key) != null, storageKey);
  const request = page.waitForRequest("**/api/banner/course-info");
  await page.locator('input[type="file"]').setInputFiles({
    name: "PrivacyFixture-000000000.txt",
    mimeType: "text/plain",
    buffer: Buffer.from([
      "Student: PrivacyFixture", "StudentID: 000000000", "Email: privacyfixture@example.invalid",
      "Plan Name: First year", "Program: BSCS", "Completed Courses:", "CS 3000 (4.0 Hours) Algorithms",
    ].join("\n")),
  });
  await expect(page.getByLabel("Plan name")).toHaveValue("First year");
  const payload = (await request).postDataJSON();
  expect(payload.keys).toContainEqual({ subject: "CS", number: "3000" });
  expect(payload).not.toHaveProperty("plan");
  await page.getByLabel("Plan name").fill("PrivacyFixture 000000000");
  await page.getByLabel("Plan name").blur();
  const warning = page.getByRole("alert").filter({ hasText: "excluded from saves" });
  await expect(warning).toContainText("plan name");
  await expect(warning).not.toContainText(sensitive);
  const text = await downloadText(page, "Export text");
  expect(text).toContain("Algorithms");
  expect(text).not.toMatch(sensitive);
  const stored = await page.evaluate((key) => localStorage.getItem(key)!, storageKey);
  expect(JSON.parse(stored).degreePlans[0].completed[0].title).toBe("Algorithms");
  expect(stored).not.toMatch(sensitive);
  await page.getByRole("navigation").getByRole("link", { name: /^(Settings|More)$/ }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(warning).toBeVisible();
  await expect(page.getByRole("button", { name: "Export JSON" })).toBeEnabled();
  const backup = await downloadText(page, "Export JSON");
  expect(JSON.parse(backup).degreePlans[0].completed[0].title).toBe("Algorithms");
  expect(backup).not.toMatch(sensitive);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(sensitive);
  expect(observed.join("\n")).not.toMatch(sensitive);
});

test("schedule exports use catalog data and keep private plan labels out of files", async ({ page }) => {
  await page.goto("/schedule");
  await page.getByLabel("Add a course").fill("CS 3000");
  await page.getByRole("button", { name: /^CS 3000 ·/ }).click();
  await page.getByRole("combobox", { name: "Section", exact: true }).selectOption("31308");
  const blockLabel = "PrivateBlockFixture";
  await page.getByRole("button", { name: "Add blocked time" }).click();
  const block = page.getByLabel("Blocked time name");
  await block.fill(blockLabel);
  await page.getByRole("button", { name: "Mon", exact: true }).click();
  await expect(page.getByLabel("Use this blocked time")).toBeChecked();
  await page.getByLabel("Plan name").fill("privacyfixture@example.invalid");
  await page.getByLabel("Plan name").blur();
  const warning = page.getByRole("alert").filter({ hasText: "excluded from saves" });
  await expect(warning).toContainText("plan name");
  const calendar = await downloadText(page, "Export .ics");
  expect(calendar).toContain("BEGIN:VEVENT\r\n");
  expect(calendar).toContain("SUMMARY:CS 3000");
  expect(calendar).not.toMatch(sensitive);
  for (const name of [
    "/run/media/PathFixture/USB/plan.pdf", "/c/Users/PathFixture/plan.pdf", "/cygdrive/c/Users/PathFixture/x.pdf",
    "Plan (/home/PathFixture/audit.pdf)", "C:\\Users\\PathFixture\\plan.txt", "Draft: file:///Users/PathFixture/plan.txt",
  ]) {
    await page.getByLabel("Plan name").fill(name);
    const unfolded = (await downloadText(page, "Export .ics")).replace(/\r\n[ \t]/g, "");
    expect(unfolded).toContain("X-WR-CALNAME:Spring 2027\r\n");
    expect(unfolded).not.toMatch(/PathFixture|audit\.pdf|plan\.txt|file:/i);
  }
  await page.getByLabel("Plan name").fill("privacyfixture@example.invalid");
  const drawn = await page.evaluateHandle(() => {
    const labels: string[] = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      labels.push(text);
      original.call(this, text, ...args);
    };
    return labels;
  });
  const image = page.waitForEvent("download");
  await page.getByRole("button", { name: "Share image" }).click();
  const filename = (await image).suggestedFilename();
  expect(filename).not.toMatch(sensitive);
  expect(filename).not.toContain(blockLabel);
  const labels = await drawn.jsonValue();
  expect(labels).toContain("Spring 2027");
  expect(labels).toContain("Blocked");
  expect(labels.join("\n")).not.toMatch(sensitive);
  expect(labels.join("\n")).not.toContain(blockLabel);
  await page.getByLabel("Plan name").fill("Fall @ Oakland");
  await page.getByLabel("Plan name").blur();
  await expect(warning).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Plan name")).toHaveValue("Fall @ Oakland");
});

test("a name found only on a legacy watch is removed before the first save and JSON download", async ({ page }) => {
  const observed = observe(page);
  const watch = {
    termCode: "202730", crn: "12345", courseKey: { subject: "TEST", number: "1000" },
    courseTitle: "Example", sectionLabel: "", addedAt: 1, lastSeatsRemaining: 0,
    lastWaitlistRemaining: 0, seatCapacity: 20, notifyOnWaitlist: false,
  };
  await page.addInitScript(({ key, watch }) => {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({
      watchlist: [{ ...watch, studentName: "PrivacyFixture", sectionLabel: "Meet PrivacyFixture" }],
    }));
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && this === localStorage && !sessionStorage.getItem("firstWrite")) {
        const notice = document.querySelector("main [role=alert]")?.textContent;
        sessionStorage.setItem("firstWrite", JSON.stringify({ notice, value }));
      }
      write.call(this, name, value);
    };
  }, { key: storageKey, watch });
  await page.goto("/settings");
  await expect(page.getByRole("alert").filter({ hasText: "removed text" })).toContainText("section label");
  const first = await page.evaluate(() => JSON.parse(sessionStorage.getItem("firstWrite")!));
  expect(first.notice).toContain("section label");
  expect(JSON.stringify(first)).not.toMatch(sensitive);
  expect(JSON.parse(first.value).watchlist).toEqual([watch]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Export JSON" })).toBeEnabled();
  const stored = await page.evaluate((key) => localStorage.getItem(key)!, storageKey);
  for (const data of [stored, await downloadText(page, "Export JSON")]) {
    expect(data).not.toMatch(sensitive);
    expect(JSON.parse(data).watchlist).toEqual([watch]);
  }
  expect(observed.join("\n")).not.toMatch(sensitive);
});

test("the first legacy write and JSON import keep both fall plans and report private text", async ({ page }) => {
  const terms = ["Algorithms", "Linear Algebra"].map((title, i) => ({
    id: `fall-${i}`, season: "fall", year: 2026 + i,
    courses: [{ id: `row-${i}`, key: null, label: `Course ${i}`, title, credits: 4 }],
  }));
  await page.addInitScript(({ key, terms }) => {
    localStorage.setItem(key, JSON.stringify({
      plans: [{ name: "Fall @ Oakland", termCode: "202730", courses: [] }],
      degreePlans: [
        { name: "privacyfixture@example.invalid", studentName: "Al", completed: [], terms: [terms[0]] },
        {
          name: "Alternate", completed: [], terms: [terms[1]],
          substitutions: [{
            id: "sub", ruleID: "core", ruleTitle: "Core", note: "Check with Al.", createdAt: 1, change: { type: "waive" },
          }, {
            id: "petition", ruleID: "petition", ruleTitle: "Petition", note: "Petition file: approved by advisor",
            createdAt: 2, change: { type: "waive" },
          }],
        },
      ],
    }));
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && this === localStorage && !sessionStorage.getItem("firstWrite")) {
        const notice = document.querySelector("main [role=alert]");
        sessionStorage.setItem("firstWrite", JSON.stringify({ notice: notice?.textContent, data: JSON.parse(value) }));
      }
      write.call(this, name, value);
    };
  }, { key: storageKey, terms });
  await page.goto("/settings");
  const notice = page.getByRole("alert").filter({ hasText: "removed text" });
  await expect(notice).toContainText("plan name");
  await expect(notice).toContainText("note");
  await expect(notice).not.toContainText(sensitive);
  const first = await page.evaluate(() => JSON.parse(sessionStorage.getItem("firstWrite")!));
  expect(first.notice).toContain("plan name");
  const exported = JSON.parse(await downloadText(page, "Export JSON"));
  function checkPlans(data: UserData) {
    expect(JSON.stringify(data)).not.toMatch(sensitive);
    expect(data.plans[0].name).toBe("Fall @ Oakland");
    expect(data.degreePlans.map((plan) => plan.terms)).toEqual([[terms[0]], [terms[1]]]);
    expect(data.degreePlans[1].substitutions[0].note).toBe("");
    expect(data.degreePlans[1].substitutions[1].note).toBe("Petition file: approved by advisor");
  }
  checkPlans(first.data);
  checkPlans(exported);
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
  exported.degreePlans[0].name = "Keep GPA at 3.5";
  exported.degreePlans[0].completed = [{ id: "row", label: "CS 3000", title: "PrivacyFixture 000000000", credits: 4 }];
  await page.getByLabel("Import JSON").setInputFiles({
    name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported)),
  });
  await expect(page.getByRole("status")).toContainText("Imported your data.");
  await expect(notice).toContainText("course title");
  await expect(notice).not.toContainText(sensitive);
  const backup = JSON.parse(await downloadText(page, "Export JSON"));
  checkPlans(backup);
  expect(backup.degreePlans[0].name).toBe("Keep GPA at 3.5");
});

test("flags filtered audit fields and lets the user correct a private course draft", async ({ page }) => {
  await page.route("**/api/banner/course-info", (route) => route.fulfill({ json: { courses: [] } }));
  await page.goto("/degree");
  await expect(page.getByRole("button", { name: "New plan" })).toBeEnabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: "audit.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Student: PrivacyFixture\nPlan Name: PrivacyFixture\nCompleted Courses:\nCS 3000 (4.0 Hours) Algorithms"),
  });
  await expect(page.getByRole("status").filter({ hasText: "removed text" })).toContainText("plan name");
  await expect(page.getByLabel("Plan name")).toHaveValue("Imported Plan");
  const draft = page.getByPlaceholder("CS 2500", { exact: true });
  await draft.fill("privacyfixture@example.invalid");
  const add = page.getByRole("button", { name: "Add completed" });
  await expect(add).toBeDisabled();
  await expect(page.getByText("Remove personal details before adding this course.")).toBeVisible();
  await draft.fill("Work @ library");
  await add.click();
  await expect(page.getByText("Work @ library", { exact: true })).toBeVisible();
});

test("an old search URL is removed from history and omitted from subsequent referrers", async ({ page }) => {
  const referrers: string[] = [];
  page.on("request", (request) => referrers.push(request.headers().referer ?? ""));
  const response = await page.goto("/search?q=privacyfixture%40example.invalid");
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(await response!.text()).not.toMatch(sensitive);
  await expect(page).toHaveURL(/\/search$/);
  await expect(page.getByPlaceholder("fundies, orgo, CS 3000, 12345")).toHaveValue("privacyfixture@example.invalid");
  expect(await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]))).not.toMatch(sensitive);
  expect(referrers.join("\n")).not.toMatch(sensitive);
});

test("opening Settings removes legacy identity fields before the first export", async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({
      preferences: { selectedTermCode: "202730" },
      degreePlans: [{
        id: "audit", name: "Year two", studentName: "PrivacyFixture", studentID: "000000000",
        importedFrom: "PrivacyFixture.pdf", completed: [], terms: [],
      }],
      searchHistory: ["CS 3000", "privacyfixture@example.invalid"],
    }));
  }, storageKey);
  await page.goto("/settings");
  const backup = await downloadText(page, "Export JSON");
  const stored = await page.evaluate((key) => localStorage.getItem(key)!, storageKey);
  for (const data of [stored, backup]) {
    expect(data).not.toMatch(sensitive);
    expect(JSON.parse(data).degreePlans[0].name).toBe("Year two");
    expect(JSON.parse(data).searchHistory).toEqual(["CS 3000"]);
  }
});

test("pausing inside an email or ID keeps partial input out of search links and history", async ({ page }) => {
  const observed = observe(page);
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => navigations.push(frame.url()));
  await page.goto("/search");
  const input = page.getByPlaceholder("fundies, orgo, CS 3000, 12345");
  await expect(page.getByRole("button", { name: "Filters" })).toBeEnabled();
  await input.fill("alex1234");
  // Pause beyond the 250 ms URL and history debounce before typing the domain.
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/search$/, { timeout: 1500 });
  await input.pressSequentially("@example.invalid");
  await expect(input).toHaveValue("alex1234@example.invalid");
  await input.fill("00123");
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/search$/, { timeout: 1500 });
  await input.pressSequentially("4567");
  await expect(input).toHaveValue("001234567");
  await input.fill("CS3000");
  await expect(page).toHaveURL(/\/search\?q=CS3000$/);
  const history = async () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).searchHistory, storageKey);
  expect(await history()).toEqual(["CS 3000"]);
  await page.goto("/");
  await page.getByLabel("Search courses").fill("alex1234");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(input).toHaveValue("alex1234");
  await expect(page).toHaveURL(/\/search$/);
  expect([...navigations, ...observed].join("\n")).not.toMatch(/alex1234|00123/i);
  expect(await page.evaluate(() => JSON.stringify([window.history.state, localStorage, sessionStorage]))).not.toMatch(/alex1234|00123/i);
  await page.reload();
  await expect(input).toHaveValue("");
  await expect.poll(history).toEqual(["CS 3000"]);
  await input.fill("31308");
  await expect(page).toHaveURL(/\/search\?q=31308$/);
  await expect.poll(history).toEqual(["31308", "CS 3000"]);
});

test("a course stays in memory until the active catalog confirms the exact key", async ({ page }) => {
  const release = Promise.withResolvers<void>();
  await page.route("**/api/catalog/202730", async (route) => {
    await release.promise;
    await route.continue();
  });
  await page.goto("/");
  await page.waitForFunction((key) => localStorage.getItem(key) != null, storageKey);
  await page.getByLabel("Search courses").fill("CS3000");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const input = page.getByPlaceholder("fundies, orgo, CS 3000, 12345");
  await expect(input).toHaveValue("CS3000");
  try {
    await page.waitForTimeout(500);
    expect(new URL(page.url()).search).toBe("");
    expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).searchHistory, storageKey)).toEqual([]);
  } finally {
    release.resolve();
  }
  await expect(page).toHaveURL(/\/search\?q=CS3000$/);
  await expect(page.getByRole("grid", { name: "Search results" })).toContainText("CS 3000");
});
