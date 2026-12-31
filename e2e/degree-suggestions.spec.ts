import { expect, test, type Page } from "@playwright/test";

function catalog(replacement: string) {
  const courses = ["1000", "2000"].map((number) => {
    const course = { subject: "ZZ", number };
    const candidate = { subject: "ZZ", number: number === "1000" ? "1100" : replacement };
    return {
      id: `ZZ ${number}`,
      kind: "notFound",
      evidence: { suggestions: [{ course, candidate, together: 2, total: 2 }], dependents: 2 },
    };
  });
  return { courses, attributes: courses.map(({ id }) => ({ id, type: "notFound" })), equivalences: [] };
}

async function openPlan(page: Page) {
  await page.clock.install();
  await page.goto("/degree");
  await page.getByLabel("Import PDF or text").setInputFiles({
    name: "courses.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Plan Name: Suggestions\nCompleted Courses:\nZZ 1000 (4 Hours)\nZZ 2000 (4 Hours)"),
  });
  await expect(page.getByRole("button", { name: "Dismiss this suggestion" })).toHaveCount(2);
}

test("dismissing one expired suggestion keeps the other visible until the refresh completes", async ({ page }) => {
  const refresh = Promise.withResolvers<void>();
  let requests = 0;
  await page.route("**/api/banner/course-info", async (route) => {
    requests++;
    if (requests === 2) await refresh.promise;
    await route.fulfill({ json: catalog(requests === 1 ? "2100" : "2200") });
  });
  await openPlan(page);
  const confirm = (pair: string) => page.getByRole("button", { name: `Confirm that ${pair}` });
  try {
    await page.clock.fastForward(5 * 60_000 + 1);
    await page.getByRole("button", { name: "Dismiss this suggestion" }).first().click();
    await expect(confirm("ZZ 1000 counts as ZZ 1100")).toHaveCount(0);
    await expect(confirm("ZZ 2000 counts as ZZ 2100")).toBeVisible({ timeout: 3000 });
    await expect.poll(() => requests, { timeout: 3000 }).toBe(2);
  } finally {
    refresh.resolve();
  }
  await expect(confirm("ZZ 2000 counts as ZZ 2200")).toBeVisible();
  await expect(confirm("ZZ 2000 counts as ZZ 2100")).toHaveCount(0);
  await expect(confirm("ZZ 1000 counts as ZZ 1100")).toHaveCount(0);
});

test("an open plan retries a failed refresh without another edit", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/banner/course-info", async (route) => {
    requests++;
    if (requests === 2) return route.fulfill({ status: 502, json: { error: "Unavailable" } });
    await route.fulfill({ json: catalog(requests === 1 ? "2100" : "2200") });
  });
  await openPlan(page);
  await page.clock.fastForward(5 * 60_000 + 1);
  await expect.poll(() => requests, { timeout: 3000 }).toBe(2);
  await expect(page.getByRole("button", { name: "Dismiss this suggestion" })).toHaveCount(0);
  await page.clock.fastForward(60_001);
  await expect(page.getByRole("button", { name: "Confirm that ZZ 2000 counts as ZZ 2200" })).toBeVisible();
  expect(requests).toBe(3);
});

test("adding a course refreshes older answers that expire during the lookup", async ({ page }) => {
  const batches: string[][] = [];
  await page.route("**/api/banner/course-info", async (route) => {
    const { keys } = route.request().postDataJSON();
    batches.push(keys.map((key: { number: string }) => key.number));
    if (batches.length === 2) {
      await page.clock.fastForward(60_000);
      return route.fulfill({ json: {
        courses: [{ id: "ZZ 3000", kind: "notFound", evidence: null }],
        attributes: [{ id: "ZZ 3000", type: "notFound" }],
        equivalences: [],
      } });
    }
    await route.fulfill({ json: catalog(batches.length === 1 ? "2100" : "2200") });
  });
  await openPlan(page);
  await page.clock.fastForward(4 * 60_000);
  await page.getByPlaceholder("CS 2500").fill("ZZ 3000");
  await page.getByRole("button", { name: "Add completed" }).click();
  await expect.poll(() => batches, { timeout: 5000 }).toEqual([["1000", "2000"], ["3000"], ["1000", "2000"]]);
  await expect(page.getByRole("button", { name: "Confirm that ZZ 2000 counts as ZZ 2200" })).toBeVisible();
});
