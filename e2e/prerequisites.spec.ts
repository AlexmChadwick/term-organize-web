import { expect, test } from "@playwright/test";

test("local dependents stay navigable when an absent course lookup fails and a retry finds nothing", async ({ page }) => {
  await page.route("**/api/banner/course?**", (route) => route.fulfill({ json: { sections: [], coursePatch: {} } }));
  let attempts = 0;
  await page.route("**/api/banner/course-info", (route) => {
    if (++attempts === 1) return route.fulfill({ status: 502, json: { error: "Unavailable" } });
    return route.fulfill({ json: { courses: [{ id: "CS 2510", kind: "notFound" }] } });
  });

  await page.goto("/course/202710/CS/2510");
  const retry = page.getByRole("button", { name: "Try again" });
  const dependent = page.getByRole("link", { name: "CS 3000", exact: true });
  await expect(retry).toBeVisible();
  await expect(dependent).toHaveAttribute("href", "/course/202710/CS/3000");

  await retry.click();
  await expect(page.getByRole("link", { name: "Search for CS 2510" })).toBeVisible();
  await expect(dependent).toHaveAttribute("href", "/course/202710/CS/3000");
  await dependent.click();
  await expect(page).toHaveURL(/\/course\/202710\/CS\/3000$/);
  await expect(page.getByRole("heading", { name: "Algorithms and Data" })).toBeVisible();
});
