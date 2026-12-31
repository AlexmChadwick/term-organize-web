import { expect, test, type Page } from "@playwright/test";
import type { CourseSection, Meeting, TermCatalog } from "../src/lib/models";

const tuesday = "2026-09-15";
const meeting: Meeting = {
  kind: "Class", days: 4, start: 660, end: 720, startDate: "2026-09-09", endDate: "2026-12-13",
  building: "Lake Hall", buildingCode: "LH", room: "101", campusCode: "BOS",
};

function roomCatalog(): TermCatalog {
  const sections: CourseSection[] = [];
  function add(title: string, ...meetings: Partial<Meeting>[]) {
    sections.push({
      subject: "TEST", number: String(1000 + sections.length), crn: String(12345 + sections.length),
      title, classType: "Lecture", sectionNumber: "01", partOfTerm: "1", campus: "Boston",
      seatCapacity: 20, seatsRemaining: 5, enrollment: 15, waitlistCapacity: 0, waitlistCount: 0,
      waitlistRemaining: 0, honors: false, crossListCRNs: [], attributes: [], restrictions: [],
      meetings: meetings.map((details) => ({ ...meeting, ...details })),
    });
  }
  add("Short workshop", { start: 600, end: 660, startDate: tuesday, endDate: tuesday });
  add("Regular lecture", {}, { days: 64, start: 1120, end: 1200 }, { room: "102", days: 2 });
  add("Afternoon lecture", { start: 780, end: 840 });
  const oakland = { building: "Apple Hall", buildingCode: "AH", campusCode: "OAK" };
  add("Oakland lecture", oakland, { ...oakland, start: 745, end: 845 });
  add("Evening workshop", { ...oakland, start: 1260, end: 1315, startDate: tuesday, endDate: tuesday });
  // More free and busy rooms than the old preview limits. Exercise numeric room ordering.
  for (let n = 2; n <= 24; n++) add("Practice", { room: String(n), start: 540, end: 630, days: n < 11 ? 4 : 2 });
  return {
    version: 1, term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 1, sectionsUpdatedAt: 1, sections, attributes: [],
    subjects: [{ code: "TEST", name: "Testing" }],
    campuses: [{ code: "BOS", name: "Boston" }, { code: "OAK", name: "Oakland" }],
    courses: sections.map(({ subject, number, title }) => ({
      subject, number, title, description: "", minCredits: 4, maxCredits: 4, specialTopics: false,
      attributes: [], postreqs: [], detailsLoaded: true,
    })),
  };
}

async function openRooms(page: Page, preferredCampus: string | null = "Boston") {
  await page.addInitScript((preferredCampus) => {
    localStorage.setItem("term-organize.user.v1", JSON.stringify({
      version: 1, preferences: { selectedTermCode: "202710", preferredCampus },
    }));
  }, preferredCampus);
  await page.route("**/api/banner/terms", (route) => route.fulfill({ json: { terms: [] } }));
  await page.route("**/api/catalog/202710", (route) => route.fulfill({ json: roomCatalog() }));
  await page.goto("/rooms");
  await expect(page.getByRole("heading", { name: "Free rooms", exact: true })).toBeVisible();
}

test("the room stays open through a live class start even when Free only hides its row", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-09-15T13:57:00Z") });
  await openRooms(page);
  await page.clock.pauseAt(new Date("2026-09-15T13:58:55Z"));
  const search = page.getByRole("searchbox");
  await search.fill("LH 101");
  await page.getByLabel("Free only").check();
  await expect(page.getByRole("status")).toHaveText("1 of 1 room free");
  await page.clock.fastForward(60_000);
  await expect(page.getByText("Right now · Tuesday at 9:59 AM")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("1 of 1 room free");
  const opener = page.getByRole("button", { name: "LH 101 Free until 10:00 AM" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "LH 101" });
  await expect(dialog.getByRole("status")).toContainText("Next: TEST 1000");
  await page.clock.fastForward(5000);
  await expect(dialog.getByRole("status")).toContainText("In use until 12:00 PM");
  await expect(dialog.getByRole("status")).toContainText("Then free until 1:00 PM");
  await expect(dialog.getByRole("link", { name: /Short workshop/ })).toContainText("In progress");
  await expect(dialog.getByText("12:00 PM to 1:00 PM")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // Radix restores focus on a zero-delay timer after the dialog unmounts.
  await page.clock.runFor(1);
  await expect(search).toBeFocused();
  await expect(page.getByText(/All matching rooms are in use/)).toBeVisible();
  await expect(page.getByRole("status")).toContainText("0 of 1 room free");
  await page.clock.fastForward(2 * 3600_000);
  await expect(page.getByRole("button", { name: "LH 101 Free until 1:00 PM" })).toBeVisible();
});

test("date and typical week distinguish short sessions, full hours and all meetings in the room", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-15T14:09:00Z"));
  await openRooms(page);
  await page.getByRole("searchbox").fill("Lake 101");
  await page.getByRole("button", { name: "Pick a date" }).click();
  const time = page.getByLabel("Time", { exact: true });
  await time.fill("10:15");
  const chart = page.getByRole("region", { name: "Free rooms by hour" });
  await expect(chart.getByText("10 AM to 11 AM, 0 of 1 room free")).toBeAttached();
  await expect(page.getByRole("link", { name: "TEST 1000" })).toHaveAttribute("href", "/course/202710/TEST/1000");
  await page.getByRole("button", { name: "Typical week" }).click();
  await expect(chart.getByText("10 AM to 11 AM, 1 of 1 room free")).toBeAttached();
  await expect(page.getByText("Typical week · Tuesday at 10:15 AM")).toBeVisible();
  const shortcut = page.getByRole("region", { name: "Free the longest" }).getByRole("button", { name: /LH 101.*45 min/ });
  await expect(shortcut).toHaveAccessibleName("LH 101 Lake Hall. Free until 11:00 AM. 45 min");
  await shortcut.click();
  const dialog = page.getByRole("dialog", { name: "LH 101" });
  await expect(dialog.getByRole("status")).toContainText("Next: TEST 1001");
  await expect(dialog.getByText("Short workshop")).toHaveCount(0);
  await expect(dialog.getByRole("link")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Week", exact: true }).click();
  await expect(dialog.getByText("Short session", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Saturday" })).toContainText("Regular lecture");
  await expect(dialog.getByRole("region", { name: "Monday" })).toContainText("No classes scheduled");
  await expect(dialog.getByRole("link", { name: /Short workshop/ })).toHaveAttribute("href", "/course/202710/TEST/1000");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(shortcut).toBeFocused();
  await page.getByLabel("Weekday").selectOption("6");
  await time.fill("19:00");
  await page.getByRole("button", { name: "LH 101 In use until 8:00 PM" }).click();
  const lecture = dialog.getByRole("link", { name: /Regular lecture/ });
  await expect(lecture).toContainText("At this time");
  await expect(lecture).toHaveAttribute("href", "/course/202710/TEST/1001");
});

test("browse all rooms with campus filters, building totals and independent sort orders", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-15T14:09:00Z"));
  await openRooms(page);
  const campus = page.getByRole("combobox", { name: "Campus", exact: true });
  await expect(campus).toHaveValue("BOS");
  const lake = page.getByRole("region", { name: "Lake Hall" });
  const rows = lake.getByRole("button");
  await expect(rows).toHaveCount(25);
  await expect(rows.first()).toContainText("LH 11");
  await expect(rows.last()).toContainText("LH 101");
  await page.getByLabel("Sort rooms").selectOption("number");
  await expect(rows.first()).toContainText("LH 2");
  await expect(rows.last()).toContainText("LH 102");
  await page.getByLabel("Free only").check();
  await expect(rows).toHaveCount(15);
  await campus.selectOption("");
  await expect(page.getByRole("status")).toContainText("16 of 26 rooms free");
  const buildings = page.getByRole("heading", { name: /Hall/ });
  await expect(buildings.first()).toContainText("Lake Hall");
  await page.getByLabel("Sort buildings").selectOption("name");
  await expect(buildings.first()).toContainText("Apple Hall");
  await page.getByRole("searchbox").fill("AH 101");
  await expect(page.getByRole("region", { name: "Free the longest" }).getByRole("button"))
    .toHaveAccessibleName("AH 101 Apple Hall. Free until 11:00 AM. 3 hr 51 min");
  await page.getByRole("searchbox").fill("LH 102");
  await expect(page.getByRole("status")).toContainText("1 of 1 room free");
  await expect(lake).toContainText("15 of 25 rooms free in building");
  await campus.selectOption("OAK");
  await expect(page.getByText(/No rooms match/)).toBeVisible();
  await expect(lake).toHaveCount(0);
});

test("All campuses at 9 AM Eastern warns only in the Oakland header", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-15T13:00:00Z"));
  await openRooms(page, null);
  const lake = page.getByRole("region", { name: "Lake Hall" }).locator("header");
  const apple = page.getByRole("region", { name: "Apple Hall" }).locator("header");
  const warning = /Outside regular class hours/;
  await expect(lake).toContainText("Tuesday at 9:00 AM");
  await expect(apple).toContainText("Tuesday at 6:00 AM");
  await expect(lake).not.toContainText(warning);
  await expect(page.getByText(warning)).toHaveCount(1);
  await expect(apple).toContainText(warning);

  // All matching rooms now share the warning, even with All campuses selected.
  await page.getByRole("searchbox").fill("Apple");
  await expect(page.getByText(warning)).toHaveCount(1);
  await expect(apple).not.toContainText(warning);
  await page.getByRole("searchbox").fill("NoSuchBuilding");
  await expect(page.getByText(warning)).toHaveCount(0);
});

for (const [instant, outside, inside] of [
  ["2026-09-09T04:30:00Z", "Apple Hall", "Lake Hall"],
  ["2026-12-14T05:30:00Z", "Lake Hall", "Apple Hall"],
]) {
  test(`All campuses at ${instant} shows the class dates only in the ${outside} header`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(instant));
    await openRooms(page, null);
    const range = /Most classes meet from 2026-09-09 to 2026-12-13/;
    await expect(page.getByText(range)).toHaveCount(1);
    await expect(page.getByRole("region", { name: inside })).not.toContainText(range);
    await expect(page.getByRole("region", { name: outside }).locator("header")).toContainText(range);
  });
}

test("Oakland uses its own live clock and shares picked wall times with Boston", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-15T21:00:00Z"));
  await openRooms(page);
  const campus = page.getByRole("combobox", { name: "Campus", exact: true });
  const chart = page.getByRole("region", { name: "Free rooms by hour" });
  const time = page.getByLabel("Time", { exact: true });
  await campus.selectOption("");
  await expect(page.getByRole("status")).toHaveText("25 of 26 rooms free");
  await expect(time).toHaveCount(0);
  await expect(chart.locator("[aria-current]")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Lake Hall/ })).toContainText("Tuesday at 5:00 PM");
  await expect(page.getByRole("heading", { name: /Apple Hall/ })).toContainText("Tuesday at 2:00 PM");
  await page.getByRole("button", { name: "AH 101 In use until 2:05 PM" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleDescription("Apple Hall · Right now · Tuesday at 2:00 PM");
  await expect(dialog.getByRole("link", { name: /Oakland lecture.*In progress/ })).toBeVisible();
  await expect(dialog).toContainText("Campus local time");
  await dialog.getByRole("button", { name: "Close" }).click();
  await campus.selectOption("OAK");
  await expect(time).toHaveValue("14:00");
  await expect(chart.locator("[aria-current]")).toHaveAttribute("title", "2 PM to 3 PM, 0 of 1 room free");
  await expect(page.getByRole("status")).toHaveText("0 of 1 room free");
  await page.getByRole("button", { name: "Pick a date" }).click();
  await time.fill("11:30");
  await campus.selectOption("");
  await page.getByRole("searchbox").fill("101");
  await expect(page.getByRole("status")).toHaveText("0 of 2 rooms free");
  await page.getByRole("button", { name: "Typical week" }).click();
  await expect(time).toHaveValue("11:30");
  await expect(page.getByRole("status")).toHaveText("0 of 2 rooms free");
});

test("after Boston midnight the chart and Oakland dialog still use Tuesday", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-16T04:30:00Z"));
  await openRooms(page);
  const campus = page.getByRole("combobox", { name: "Campus", exact: true });
  const date = page.getByLabel("Date", { exact: true });
  await expect(date).toHaveValue("2026-09-16");
  await campus.selectOption("");
  await page.getByRole("searchbox").fill("101");
  await expect(page.getByRole("status")).toHaveText("1 of 2 rooms free");
  await expect(page.getByRole("heading", { name: /Lake Hall/ })).toContainText("Wednesday at 12:30 AM");
  await expect(page.getByRole("heading", { name: /Apple Hall/ })).toContainText("Tuesday at 9:30 PM");
  await expect(page.getByText("11 AM to 12 PM, 1 of 2 rooms free")).toBeAttached();
  await campus.selectOption("OAK");
  await expect(date).toHaveValue(tuesday);
  await expect(page.getByText(/Outside regular class hours/)).toHaveCount(0);
  await page.getByRole("button", { name: "AH 101 In use until 9:55 PM" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("region", { name: "Tuesday" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Evening workshop/ })).toContainText("In progress");
});

test("incomplete inputs and missing term locations never imply an available room", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T04:12:00Z"));
  await page.route("**/api/catalog/202730", (route) => route.fulfill({ json: {
    ...roomCatalog(), term: { code: "202730", bannerDescription: "Spring 2027 Semester" }, sections: [],
  } }));
  await openRooms(page);
  await expect(page.getByText(/Outside regular class hours/)).toBeVisible();
  const range = "Most classes meet from 2026-09-09 to 2026-12-13.";
  await expect(page.getByText(`${range} Choose Typical week to see the regular schedule.`)).toBeVisible();
  await page.getByRole("region", { name: "Lake Hall" }).getByRole("button").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(range, { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("Choose Typical week");
  await dialog.getByRole("button", { name: "Close" }).click();
  const date = page.getByLabel("Date", { exact: true });
  await expect(date).toHaveValue("2026-12-15");
  await date.fill("");
  await expect(page.getByRole("status")).toContainText("Choose a valid day and time");
  await expect(page.getByRole("region", { name: "Lake Hall" })).toHaveCount(0);
  await date.fill(tuesday);
  await page.getByLabel("Time", { exact: true }).fill("10:15");
  await expect(page.getByText(/Most classes meet|Outside regular/)).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("15 of 25 rooms free");
  await page.getByRole("button", { name: "Now" }).click();
  await expect(date).toHaveValue("2026-12-15");
  await page.getByLabel("Term", { exact: true }).selectOption("202730");
  await expect(page.getByText(/no classroom locations/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Lake Hall" })).toHaveCount(0);
});

test("free and booked segments contrast before and after the time marker in both themes", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-15T16:05:00Z"));
  await openRooms(page);
  await page.getByRole("searchbox").fill("LH 101");
  const track = page.getByRole("region", { name: "Lake Hall" }).getByTitle("Free 7:00 AM to 10:00 AM").locator("..");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    // Sample the rendered pixels, including the past-time overlay, between hour ticks.
    const png = await track.screenshot({ scale: "css" });
    const [past, future] = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      function luminance(hour: number) {
        const pixel = ctx.getImageData(canvas.width * (hour - 7) / 15, canvas.height / 2, 1, 1).data;
        const [r, g, b] = Array.from(pixel, (v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      return [9.5, 12.5].map((hour) => {
        const free = luminance(hour);
        const booked = luminance(hour + 1);
        return (Math.max(free, booked) + 0.05) / (Math.min(free, booked) + 0.05);
      });
    }, `data:image/png;base64,${png.toString("base64")}`);
    expect(past, `${theme} past`).toBeGreaterThanOrEqual(3);
    expect(future, `${theme} future`).toBeGreaterThanOrEqual(3);
  }
});
