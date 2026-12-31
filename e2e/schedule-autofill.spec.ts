import { expect, test, type Page } from "@playwright/test";

function row(number: string, crn?: string) {
  return { id: number, key: { subject: "CS", number }, label: `CS ${number}`, title: "", credits: 4, crn };
}

function degree(id: string, courses: ReturnType<typeof row>[], year = 2027) {
  return {
    id, name: id, completed: [], isPrimary: true,
    terms: [{ id: "spring", season: "spring", year, courses }],
  };
}

function schedule(id: string, isPrimary: boolean) {
  return {
    id, name: id, isPrimary, termCode: "202730", createdAt: 1, updatedAt: 1,
    courses: [{ key: row("3000").key, colorIndex: 0, excludedCRNs: [], isRequired: true, pinnedCRN: "31308" }],
    selectedCRNs: ["31308"], favoriteCombinations: [["31308"]], manualPinsMigrated: true,
    filters: { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 },
  };
}

function legacySchedule(...selectedCRNs: string[]) {
  const first = schedule("First", true);
  return {
    ...first, manualPinsMigrated: undefined, selectedCRNs,
    courses: [{ ...first.courses[0], pinnedCRN: undefined }],
  };
}

async function openSchedule(page: Page, data: object) {
  await page.addInitScript((fixture) => {
    const key = "term-organize.user.v1";
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ version: 1, preferences: { selectedTermCode: "202730" }, ...fixture }));
    }
  }, data);
  await page.goto("/schedule");
  return page.getByRole("region", { name: "Schedule autofill" });
}

async function savedSections(page: Page) {
  return page.evaluate(() => {
    const { courses, selectedCRNs, manualPinsMigrated } = JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0];
    return { courses, selectedCRNs, manualPinsMigrated };
  });
}

test("preview sources, skip unavailable courses and add the first schedule in one edit", async ({ page }) => {
  const card = await openSchedule(page, {
    degreePlans: [
      degree("Unavailable", [row("9999")]),
      degree("Stale", [row("1800", "31308")]),
      {
        ...degree("Main", [row("3000", "31308"), row("1800"), row("3200"), row("9999")]),
        isPrimary: false, completed: [row("1800")],
      },
    ],
  });
  const picker = card.getByRole("combobox", { name: "Course source" });
  await expect(picker).toHaveValue("degree-Main-spring");
  await expect(card).toContainText("2 courses · 8 credits");
  await expect(card).toContainText("CS 3000 · CRN 31308 Algorithms and Data");
  await expect(card).toContainText("CS 3200 Introduction to Databases");
  await expect(card).not.toContainText("CS 1800");
  await expect(card).toContainText("Not offered this term · CS 9999");
  await expect(picker.locator('option[value="degree-Stale-spring"]')).toHaveText("“Stale” · Spring 2027 · nothing to add");
  await picker.selectOption("degree-Stale-spring");
  await expect(card).toContainText("Section unavailable · CS 1800 CRN 31308");
  await expect(card).not.toContainText("Not offered this term");
  await expect(card.getByRole("button", { name: "Nothing to add" })).toBeDisabled();
  await picker.selectOption("degree-Unavailable-spring");
  await expect(card.getByRole("button", { name: "Nothing to add" })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans)).toEqual([]);

  await picker.selectOption("degree-Main-spring");
  const add = card.getByRole("button", { name: "Add 2 courses" });
  await add.click();
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await expect(page.getByLabel("Required", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("combobox", { name: "Section", exact: true }).first()).toHaveValue("31308");
  await undo.press("Enter");
  await expect(add).toBeFocused();
  await expect(page.getByLabel("Required", { exact: true })).toHaveCount(0);
  await add.click();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Section", exact: true }).first()).toHaveValue("31308");
  await expect(page.getByRole("combobox", { name: "Section", exact: true }).last()).toHaveValue("");
  await expect(page.getByLabel("Required", { exact: true })).toHaveCount(2);
  await expect(card).toHaveCount(0);
  await expect(undo).toHaveCount(0);
});

for (const pinnedFirst of [false, true]) {
  test(`keep the planned section and course order with the pin ${pinnedFirst ? "first" : "last"}`, async ({ page }) => {
    const pinned = row("3000", "31897");
    const unpinned = row("3000");
    const card = await openSchedule(page, {
      degreePlans: [degree("Main", [
        row("1800"), pinnedFirst ? pinned : unpinned, row("3200"), pinnedFirst ? unpinned : pinned,
      ])],
    });
    await expect(card.getByRole("listitem")).toContainText(["CS 1800", "CS 3000 · CRN 31897", "CS 3200"]);
    await card.getByRole("button", { name: "Add 3 courses" }).click();
    await expect(page.getByRole("combobox", { name: "Section", exact: true }).nth(1)).toHaveValue("31897");
  });
}

test("copy a schedule or choose the closest semester without reusing its section number", async ({ page }) => {
  const card = await openSchedule(page, {
    plans: [schedule("First", true)],
    degreePlans: [degree("Later", [row("3200", "31060")], 2028)],
  });
  await page.getByRole("button", { name: "New plan" }).click();
  const picker = card.getByRole("combobox", { name: "Course source" });
  await expect(picker).toHaveValue("schedule-First");
  await expect(card).toContainText("CS 3000 · CRN 31308");
  const add = card.getByRole("button", { name: "Add 1 course" });
  await add.click();
  const section = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(section).toHaveValue("31308");
  await page.getByRole("button", { name: "Undo" }).click();
  await picker.selectOption("degree-Later-spring");
  await expect(card).toContainText("Closest semester you planned");
  await expect(card).not.toContainText("31060");
  await add.click();
  await expect(section).toHaveValue("");
  await expect(card).toHaveCount(0);
  await section.selectOption("31060");
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await page.getByRole("button", { name: "First", exact: true }).click();
  await expect(section).toHaveValue("31308");
});

test("copy both manual selections from a legacy schedule before generating it", async ({ page }) => {
  const card = await openSchedule(page, { plans: [legacySchedule("31308", "31897")] });
  await page.getByRole("button", { name: "New plan" }).click();
  await expect(card.getByRole("listitem")).toContainText(["CRN 31308", "CRN 31897"]);
  await card.getByRole("button", { name: "Add 2 courses" }).click();
  const sections = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(sections.first()).toHaveValue("31308");
  await expect(sections.last()).toHaveValue("31897");
});

test("add and undo a second planned section without changing the first pin", async ({ page }) => {
  const card = await openSchedule(page, {
    plans: [schedule("First", true)],
    degreePlans: [degree("Main", [row("3000", "31308"), row("3000", "31897")])],
  });
  await expect(card.getByRole("listitem")).toHaveText(["CS 3000 · CRN 31897"]);
  await card.getByRole("button", { name: "Add 1 course" }).click();
  const sections = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(sections).toHaveCount(2);
  await expect(sections.first()).toHaveValue("31308");
  await expect(sections.last()).toHaveValue("31897");
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(sections).toHaveValue("31308");
  await expect(card.getByRole("listitem")).toHaveText(["CS 3000 · CRN 31897"]);
});

test("preview preserves a legacy target, Add pins both sections and Undo restores the original choice", async ({ page }) => {
  const card = await openSchedule(page, {
    plans: [legacySchedule("31308")],
    degreePlans: [degree("Main", [row("3000", "31308"), row("3000", "31897")])],
  });
  const sections = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(sections).toHaveValue("31308");
  await expect(card.getByRole("listitem")).toHaveText(["CS 3000 · CRN 31897"]);
  const before = await savedSections(page);
  expect(before.courses[0].pinnedCRN).toBeUndefined();
  expect(before.manualPinsMigrated).toBeUndefined();

  await card.getByRole("button", { name: "Add 1 course" }).click();
  expect(await savedSections(page)).toMatchObject({
    courses: [{ pinnedCRN: "31308" }, { pinnedCRN: "31897" }],
    selectedCRNs: ["31308", "31897"],
    manualPinsMigrated: true,
  });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(sections).toHaveValue("31308");
  expect(await savedSections(page)).toEqual(before);
  await expect(card.getByRole("listitem")).toHaveText(["CS 3000 · CRN 31897"]);
});

test("count only new courses when two existing manual sections shared one legacy row", async ({ page }) => {
  const card = await openSchedule(page, {
    plans: [legacySchedule("31308", "31897")],
    degreePlans: [degree("Main", [row("3200")])],
  });
  await card.getByRole("button", { name: "Add 1 course" }).click();
  await expect(page.getByText("Added 1 course", { exact: true })).toBeVisible();
  const sections = page.getByRole("combobox", { name: "Section", exact: true });
  await expect(sections).toHaveCount(3);
  await expect(sections.nth(0)).toHaveValue("31308");
  await expect(sections.nth(1)).toHaveValue("31897");
});

test("autofill leaves a generated selection on a migrated target unpinned", async ({ page }) => {
  const card = await openSchedule(page, {
    plans: [{ ...legacySchedule("31308"), manualPinsMigrated: true }],
    degreePlans: [degree("Main", [row("3000", "31897"), row("3200")])],
  });
  await expect(card.getByRole("listitem")).toHaveText(["CS 3200"]);
  await card.getByRole("button", { name: "Add 1 course" }).click();
  const saved = await savedSections(page);
  expect(saved.courses[0].pinnedCRN).toBeUndefined();
  expect(saved.selectedCRNs).toEqual(["31308"]);
});

test("undo keeps the original pin and favorites, dismissal applies only to the current schedule", async ({ page }) => {
  const card = await openSchedule(page, {
    plans: [schedule("First", true), schedule("Second", false)],
    degreePlans: [degree("Main", [row("3000"), row("3200", "31060"), row("1800", "31308")])],
  });
  await expect(card.getByRole("heading")).toHaveText("1 more course from “Main” · Spring 2027");
  await expect(card).toContainText("Section unavailable · CS 1800 CRN 31308");
  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByRole("button", { name: "Use this week" })).toBeVisible();
  await card.getByRole("button", { name: "Add 1 course" }).click();
  await expect(page.getByRole("button", { name: "Use this week" })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Section", exact: true }).last()).toHaveValue("31060");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("combobox", { name: "Section", exact: true })).toHaveValue("31308");
  const first = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0]);
  expect(first).toMatchObject({ selectedCRNs: ["31308"], favoriteCombinations: [["31308"]] });
  await card.getByRole("button", { name: "Dismiss suggestion" }).click();
  await expect(page.getByRole("heading", { name: "Courses", exact: true })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Section", exact: true })).toHaveValue("31308");
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Second", exact: true }).click();
  await expect(card.getByRole("button", { name: "Add 1 course" })).toBeVisible();
});
