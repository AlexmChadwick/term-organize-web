import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // These meeting times and CRNs come from the bundled Spring 2027 snapshot.
  await page.addInitScript(() => {
    const key = "term-organize.user.v1";
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ version: 1, preferences: { selectedTermCode: "202730" } }));
    }
  });
  await page.goto("/schedule");
});

async function addCourse(page: Page, code: string) {
  await page.getByLabel("Add a course").fill(code);
  await page.getByRole("button", { name: new RegExp(`^${code} ·`) }).click();
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: code }) });
  return row.getByRole("combobox", { name: "Section" });
}

test("Use this section replaces a generated lecture in the week and every export", async ({ page, context }) => {
  const picker = await addCourse(page, "CS 3000");
  await page.getByRole("button", { name: "Generate schedules" }).click();
  const preview = page.getByText(/^CS 3000 \d{5}$/);
  await expect(preview).toBeVisible();
  const next = page.getByRole("button", { name: "Next", exact: true });
  while ((await preview.innerText()) !== "CS 3000 31308" && await next.isEnabled()) await next.click();
  await expect(preview).toHaveText("CS 3000 31308");
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(picker).toHaveValue("31308");
  await page.goto("/section/202730/33214");
  await page.getByRole("button", { name: "Use this section" }).click();
  await expect(page.getByText("On your week", { exact: true })).toBeVisible();
  await page.goto("/schedule");
  await expect(picker).toHaveValue("33214");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0].selectedCRNs))
    .toEqual(["33214"]);
  await expect(page.locator('.week a[href="/section/202730/31308"]')).toHaveCount(0);
  await expect(page.locator('.week a[href="/section/202730/33214"]')).toHaveCount(2);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy CRNs" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("33214");
  const calendar = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export .ics" }).click();
  const contents = await readFile(await (await calendar).path(), "utf8");
  expect(contents.match(/^UID:.*$/gm)).toEqual([expect.stringContaining("-33214-0@neuclasssearch")]);

  const labels = await page.evaluateHandle(() => {
    const crns: string[] = [];
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (text.includes("CRN ")) crns.push(text);
      draw.call(this, text, ...args);
    };
    return crns;
  });
  const image = page.waitForEvent("download");
  await page.getByRole("button", { name: "Share image" }).click();
  await image;
  expect(await labels.jsonValue()).toEqual(["Lecture 04 · CRN 33214"]);
});

for (const exists of [true, false]) {
  test(`Use this section confirms a reassigned CRN on a ${exists ? "saved" : "new"} course`, async ({ page }) => {
    await expect(await addCourse(page, "CS 3200")).toBeVisible();
    if (exists) await expect(await addCourse(page, "MATH 2331")).toBeVisible();
    await page.evaluate(() => {
      const key = "term-organize.user.v1";
      const data = JSON.parse(localStorage.getItem(key)!);
      data.plans[0].courses[0].pinnedCRN = "30257";
      data.plans[0].selectedCRNs = ["30257"];
      localStorage.setItem(key, JSON.stringify(data));
    });
    await page.goto("/section/202730/30257");
    const use = page.getByRole("button", { name: "Use this section" });
    const status = page.getByText("On your week", { exact: true });
    await expect(use).toBeVisible();
    await expect(status).toHaveCount(0);
    await use.click();
    await expect(status).toBeVisible();
    await page.goto("/schedule");
    await expect(page.locator('.week a[href="/section/202730/30257"]').first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove CRN 30257" })).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0]
      .courses.map((row: { pinnedCRN?: string }) => row.pinnedCRN ?? null))).toEqual([null, "30257"]);
  });
}

test("the grid, clipboard and downloads agree after a saved pin changes course", async ({ page, context }, testInfo) => {
  await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await expect(databases).toBeVisible();
  const math = await addCourse(page, "MATH 2331");
  await expect(math).toBeVisible();
  await page.evaluate(() => {
    const key = "term-organize.user.v1";
    const data = JSON.parse(localStorage.getItem(key)!);
    const plan = data.plans[0];
    plan.name = "  Week A  ";
    plan.courses[0].pinnedCRN = "33214";
    plan.courses[1].pinnedCRN = "30257"; // Now MATH 2331. The valid CS 3200 selection is 37966.
    plan.selectedCRNs = ["30257", "37966", "31308", "33214"];
    localStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  const removePin = page.getByRole("button", { name: "Remove CRN 30257" });
  await expect(removePin).toBeVisible();
  await expect(page.getByText(/CRN 30257 was pinned to CS 3200 and now belongs to MATH 2331/)).toBeVisible();
  await expect(databases).toHaveValue("37966");
  await expect(math).toHaveValue("");
  const crns = ["33214", "37966"];
  await expect(page.locator('.week a[href="/section/202730/31308"]')).toHaveCount(0);
  for (const crn of crns) {
    await expect(page.locator(`.week a[href="/section/202730/${crn}"]`)).toHaveCount(2);
  }
  await expect(page.locator('.week a[href="/section/202730/30257"]')).toHaveCount(0);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy CRNs" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(crns.join("\n"));

  const calendar = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export .ics" }).click();
  const ics = await calendar;
  expect(ics.suggestedFilename()).toBe("Week A - Spring 2027.ics");
  const contents = await readFile(await ics.path(), "utf8");
  expect(contents).toContain("X-WR-CALNAME:Week A - Spring 2027\r\n");
  expect([...contents.matchAll(/^UID:.*-(\d{5})-0@neuclasssearch/gm)].map((match) => match[1])).toEqual(crns);
  expect(contents).not.toContain("MATH 2331");

  const image = page.waitForEvent("download");
  await page.getByRole("button", { name: "Share image" }).click();
  const png = await image;
  expect(png.suggestedFilename()).toBe("Week A - Spring 2027.png");
  const path = testInfo.outputPath("schedule.png");
  await png.saveAs(path);
  const decoded = await page.evaluate(async (base64) => {
    const picture = new Image();
    picture.src = "data:image/png;base64," + base64;
    await picture.decode();
    return [picture.naturalWidth, picture.naturalHeight];
  }, (await readFile(path)).toString("base64"));
  expect(decoded[0]).toBeGreaterThan(0);
  expect(decoded[1]).toBeGreaterThan(0);

  await removePin.click();
  await expect(removePin).toHaveCount(0);
  await page.reload();
  await expect(databases).toHaveValue("37966");
  await expect(math).toHaveValue("");
  await expect(removePin).toHaveCount(0);
  expect(await page.evaluate(() => {
    const plan = JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0];
    return [plan.courses[1].pinnedCRN ?? null, plan.selectedCRNs.includes("30257")];
  })).toEqual([null, false]);
  await math.selectOption("30257");
  await expect(page.locator('.week a[href="/section/202730/30257"]').first()).toBeVisible();
});

test("switching plans with identical CRNs clears export feedback", async ({ page, context }) => {
  const picker = await addCourse(page, "CS 3000");
  await picker.selectOption("31308");
  const name = page.getByLabel("Plan name");
  await name.fill("Week A");
  await page.getByRole("button", { name: "New plan" }).click();
  await page.getByRole("button", { name: /^Autofill Copy/ }).click();
  await expect(picker).toHaveValue("31308");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy CRNs" }).click();
  const feedback = page.getByRole("status").filter({ hasText: "CRNs copied." });
  await expect(feedback).toBeVisible();
  await page.getByRole("button", { name: "Week A", exact: true }).click();
  await expect(name).toHaveValue("Week A");
  await expect(picker).toHaveValue("31308");
  await expect(feedback).toHaveCount(0);
});

test("failed exports offer readable feedback and manual registration on both copy buttons", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const algorithms = await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await algorithms.selectOption("31308");
  await databases.selectOption("37966");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
    } });
    HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
  });
  const copy = page.getByRole("button", { name: "Copy CRNs" });
  const fallback = page.getByRole("textbox", { name: "Registration CRNs" });
  const status = page.getByRole("status");
  await copy.click();
  await expect(status.filter({ hasText: "Select and copy the CRNs below" })).toBeVisible();
  await expect(fallback).toHaveValue("31308\n37966");
  await fallback.focus();
  expect(await fallback.evaluate((field: HTMLTextAreaElement) =>
    field.value.slice(field.selectionStart, field.selectionEnd))).toBe("31308\n37966");
  await page.getByRole("button", { name: "Share image" }).click();
  await expect(status.filter({ hasText: "Could not create the schedule image" })).toBeVisible();
  await expect(fallback).toHaveCount(0);
  await page.evaluate(() => {
    HTMLAnchorElement.prototype.click = () => { throw new Error("Download denied"); };
  });
  await page.getByRole("button", { name: "Export .ics" }).click();
  await expect(status.filter({ hasText: "Could not download the calendar" })).toBeVisible();

  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(copy).toHaveCount(2);
  await copy.last().click();
  await expect(fallback).toHaveValue("31308\n37966");
  expect(errors).toEqual([]);
});

test("apply an alternative generated week and keep the pinned section after reload", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await algorithms.selectOption("31308");
  await expect(databases).toHaveValue("");

  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByText(/^Option 1 of /)).toBeVisible();
  const preview = page.getByText(/CS 3000 31308 · CS 3200 \d{5}/);
  const first = await preview.innerText();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^Option 2 of /)).toBeVisible();
  await expect(preview).not.toHaveText(first);
  const crn = (await preview.innerText()).match(/CS 3200 (\d{5})/)![1];
  await expect(databases).toHaveValue("");

  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(databases).toHaveValue(crn);
  await page.reload();
  await expect(algorithms).toHaveValue("31308");
  await expect(databases).toHaveValue(crn);
  await expect(page.locator(`a[href="/section/202730/${crn}"]`).getByText("CS 3200").first()).toBeVisible();
  await expect(page.getByText(/time conflict/)).toHaveCount(0);
});

test("show the overlap for conflicting pins and clear it when a section changes", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  const databases = await addCourse(page, "CS 3200");
  await algorithms.selectOption("33214");
  await databases.selectOption("37966");
  const warning = page.getByText("1 time conflict", { exact: true });
  const overlap = page.getByText(/CS 3000 overlaps CS 3200 .* Tue, Fri 1:35 .* 3:15 PM/);
  await expect(warning).toBeVisible();
  await expect(overlap).toBeVisible();

  const generate = page.getByRole("button", { name: "Generate schedules" });
  await generate.click();
  await expect(page.getByText("CS 3000 and CS 3200 always overlap")).toBeVisible();
  await expect(page.getByRole("button", { name: "Use this week" })).toHaveCount(0);

  await databases.selectOption("31060");
  await expect(warning).toHaveCount(0);
  await expect(overlap).toHaveCount(0);
  await page.reload();
  await expect(databases).toHaveValue("31060");
  await expect(warning).toHaveCount(0);
  await generate.click();
  await expect(page.getByText("1 schedule fit.")).toBeVisible();
  await expect(page.getByText("CS 3000 33214 · CS 3200 31060")).toBeVisible();
});
