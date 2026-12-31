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

const fridayRestriction = "No classes on Fridays after 3pm";

async function readWish(page: Page, wish: string) {
  await page.getByLabel("Describe the week").fill(wish);
  await page.getByRole("button", { name: "Read that into preferences" }).press("Enter");
}

test("skipped clocks and availability explain why saved days and blocks did not change", async ({ page }) => {
  await readWish(page, "Mondays off");
  await readWish(page, "No classes on Fridays after 9:345, I'm available Tuesdays from 6pm to 8pm, ideally after 10am");
  const feedback = page.getByRole("status", { name: "Preference feedback" });
  await expect(feedback).toContainText("invalid time 9:345");
  await expect(feedback).toContainText("Cannot set availability");
  await page.reload();
  await expect(page.getByRole("button", { name: "Mon off", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Fri off", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("No earlier than")).toHaveValue("10:00");
  await expect(page.getByRole("combobox", { name: "Early classes" })).toHaveValue("preferred");
  await expect(page.getByLabel("Use this blocked time")).toHaveCount(0);
});

for (const [hours, minutes, label] of [[2.25, 135, "2 h 15 min"], [12, 720, "12 h"]] as const) {
  test(`workload limits of eight classes and ${minutes} minutes remain exact and valid after reload`, async ({ page }) => {
    await readWish(page, `8 classes and ${hours} hours per day`);
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await page.getByText("More preferences", { exact: true }).click();
      const classes = page.getByRole("spinbutton", { name: "At most 8 classes a day" });
      const duration = page.getByRole("spinbutton", { name: /of class a day/ });
      await expect(classes).toHaveValue("8");
      await expect(duration).toHaveValue(String(minutes));
      await expect(duration).toHaveAccessibleName(new RegExp(`At most ${label} of class a day`));
      for (const field of [classes, duration]) {
        expect(await field.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(true);
      }
    }
  });
}

test("workload inputs accept individual minutes and clamp edits to the supported range", async ({ page }) => {
  await readWish(page, "3 classes and 5 hours per day");
  await page.getByText("More preferences", { exact: true }).click();
  const classes = page.getByRole("spinbutton", { name: /^At most \d+ class(?:es)? a day$/ });
  const duration = page.getByRole("spinbutton", { name: /of class a day/ });
  await duration.selectText();
  await duration.pressSequentially("136");
  await duration.blur();
  await expect(duration).toHaveValue("136");
  await expect(duration).toHaveAccessibleName(/2 h 16 min/);
  await duration.press("ArrowUp");
  await expect(duration).toHaveValue("137");
  for (const [input, limit, minutes] of [["999", "8", "720"], ["0", "1", "60"]]) {
    await classes.fill(input);
    await classes.blur();
    await duration.fill(input);
    await duration.blur();
    await expect(classes).toHaveValue(limit);
    await expect(duration).toHaveValue(minutes);
  }
});

test("a commitment and three weekday limits survive reload without changing global times", async ({ page }) => {
  await readWish(page, "I'd like Thursdays 6-8pm but work Tuesdays 6-8pm");
  const feedback = page.getByRole("status", { name: "Preference feedback" });
  await expect(feedback).toContainText("Cannot set availability");
  await expect(feedback).toContainText("1 blocked time");
  await readWish(page, "No classes after 3pm on Fridays, Monday sections before 9am, Wednesday courses after 1pm");
  await expect(feedback).toHaveText("3 blocked times");
  await page.reload();
  await expect(page.getByLabel("Blocked time name")).toHaveCount(4);
  await expect(page.getByLabel("Blocked time name").first()).toHaveValue("work");
  for (const day of ["Tue", "Fri", "Mon", "Wed"]) {
    await expect(page.getByRole("button", { name: day + " blocked", exact: true })).toBeVisible();
  }
  await expect(page.getByLabel("No earlier than")).toHaveValue("");
  await expect(page.getByLabel("Done by")).toHaveValue("");
});

test("a Friday afternoon restriction lasts until midnight without changing global limits", async ({ page }) => {
  await readWish(page, fridayRestriction);
  await expect(page.getByText("1 blocked time", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Fri blocked", exact: true })).toBeVisible();
  await expect(page.getByLabel("Starts", { exact: true })).toHaveValue("15:00");
  await expect(page.getByLabel("Ends", { exact: true })).toHaveValue("00:00");
  await expect(page.getByLabel("Classes during this time")).toHaveValue("required");
  await expect(page.getByLabel("No earlier than")).toHaveValue("");
  await expect(page.getByLabel("Done by")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Fri off", exact: true })).toHaveAttribute("aria-pressed", "false");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("term-organize.user.v1")!).plans[0].preferences);
  expect(stored.daysOff).toBe(0);
  expect(stored.blockedTimes).toMatchObject([{ days: 32, start: 900, end: 1440, strength: "required", isEnabled: true }]);
});

test("keyboard feedback announces a conflict and survives generation", async ({ page }) => {
  await addCourse(page, "CS 3000");
  const feedback = page.getByRole("status", { name: "Preference feedback" });
  await expect(feedback).toBeEmpty();
  await expect(feedback).toHaveAttribute("aria-live", "polite");
  await expect(feedback).toHaveAttribute("aria-atomic", "true");
  await readWish(page, "done by 5pm");
  await readWish(page, "after 6pm");
  await expect(page.getByRole("button", { name: "Read that into preferences" })).toBeFocused();
  const conflict = "Time limits conflict. Kept the saved times.";
  await expect(feedback).toHaveText(conflict);
  await page.getByRole("button", { name: "Generate schedules" }).click();
  await expect(page.getByRole("button", { name: "Use this week" })).toBeVisible();
  await expect(feedback).toHaveText(conflict);
  await readWish(page, "Choir Tue 8pm-6pm");
  await expect(feedback).toHaveText("Skipped invalid time range for Choir (8pm to 6pm).");
  await readWish(page, "Max 1 class per day and 1 hour per day, no early classes");
  await expect(feedback).toHaveText("Avoid Early morning, Morning · Up to 1 class a day · Up to 1 hour a day");
});

test("confirming a duplicate enables or strengthens the existing restriction", async ({ page }) => {
  await addCourse(page, "CS 3000");
  await page.getByRole("combobox", { name: "Sort" }).selectOption("latestStart");
  const enabled = page.getByLabel("Use this blocked time");
  const strength = page.getByLabel("Classes during this time");
  const feedback = page.getByRole("status", { name: "Preference feedback" });
  const generate = page.getByRole("button", { name: "Generate schedules" });
  await readWish(page, fridayRestriction);
  await enabled.uncheck();
  await readWish(page, fridayRestriction);
  await expect(enabled).not.toBeChecked();
  await expect(feedback).toContainText("turned off. This restriction is not enforced until you confirm.");
  await generate.click();
  await expect(page.getByText("CS 3000 41144", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Enable No classes/ }).click();
  await expect(enabled).toBeChecked();
  await expect(page.getByRole("button", { name: "Use this week" })).toHaveCount(0);
  await expect(feedback).toContainText("is now required.");
  await strength.selectOption("preferred");
  await readWish(page, fridayRestriction);
  await expect(strength).toHaveValue("preferred");
  await expect(feedback).toContainText("only preferred. This restriction is not enforced until you confirm.");
  await page.getByRole("button", { name: /^Make required No classes/ }).press("Enter");
  await expect(feedback).toContainText("is now required.");
  await page.reload();
  await expect(enabled).toHaveCount(1);
  await expect(enabled).toBeChecked();
  await expect(strength).toHaveValue("required");
  await generate.click();
  await expect(page.getByText("2 schedules fit.", { exact: true })).toBeVisible();
});

test("applying a Friday restriction discards the previous unpinned week", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  await page.getByRole("combobox", { name: "Sort" }).selectOption("latestStart");
  const generate = page.getByRole("button", { name: "Generate schedules" });
  const use = page.getByRole("button", { name: "Use this week" });
  await generate.click();
  // CRN 41144 meets on Tuesday and Friday from 15:25 to 17:05.
  await expect(page.getByText("CS 3000 41144", { exact: true })).toBeVisible();
  await readWish(page, fridayRestriction);
  await expect(use).toHaveCount(0);
  await expect(page.getByText(/schedules fit/)).toHaveCount(0);
  await expect(algorithms).toHaveValue("");
  await generate.click();
  await expect(page.getByText("CS 3000 31897", { exact: true })).toBeVisible();
  await use.click();
  await expect(algorithms).toHaveValue("31897");
  await page.getByRole("button", { name: "New plan" }).click();
  await expect(use).toHaveCount(0);
});

test("a late worker reply cannot restore a week after preferences change", async ({ page }) => {
  const algorithms = await addCourse(page, "CS 3000");
  await page.getByRole("combobox", { name: "Sort" }).selectOption("latestStart");
  await page.evaluate(() => {
    // Pause delivery of the first real search result until its replacement is visible.
    let held = false;
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (event) => {
          const first = event.data?.result?.schedules?.[0];
          if (held || !first) return;
          held = true;
          event.stopImmediatePropagation();
          document.documentElement.dataset.held = first.crns.join(",");
          window.addEventListener("release-week", () => {
            this.dispatchEvent(new MessageEvent("message", { data: event.data }));
          }, { once: true });
        });
      }
    };
  });
  const generate = page.getByRole("button", { name: "Generate schedules" });
  await generate.click();
  await expect(page.locator("html")).toHaveAttribute("data-held", "41144");
  await readWish(page, fridayRestriction);
  await expect(generate).toBeEnabled();
  await generate.click();
  await expect(page.getByText("CS 3000 31897", { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("release-week")));
  await page.getByRole("button", { name: "Use this week" }).click();
  await expect(algorithms).toHaveValue("31897");
  await expect(page.getByText("CS 3000 41144", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Preference feedback" })).toHaveText("1 blocked time");
  await page.getByLabel("Use this blocked time").uncheck();
  await expect(page.getByRole("button", { name: "Use this week" })).toHaveCount(0);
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
  await expect(page.getByRole("button", { name: "Make optional" }).first()).toBeVisible();
  await readWish(page, fridayRestriction);
  await expect(page.getByText("CS 3000 and CS 3200 always overlap")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Make optional" })).toHaveCount(0);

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
