import { expect, test } from "@playwright/test";

test("the planner hydrates with a fresh nonce and keeps typed preferences local", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const marker = "local-preference-annotation";
  const unexpected: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    if (url.origin !== origin) unexpected.push(url.origin);
    if (request.url().includes(marker) || request.postData()?.includes(marker)) unexpected.push("preference text");
  });
  await page.addInitScript(() => {
    localStorage.setItem("term-organize.theme", "dark");
    document.addEventListener("securitypolicyviolation", (event) => {
      document.documentElement.dataset.policyViolation = event.effectiveDirective;
    });
  });

  const response = await page.goto("/schedule");
  const policy = response!.headers()["content-security-policy"];
  const nonce = policy.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  expect(policy).toContain("connect-src 'self'");
  expect(response!.headers()["x-content-type-options"]).toBe("nosniff");
  expect(await page.evaluate(() =>
    Array.from(document.head.querySelectorAll("script")).find((script) => script.text.includes("term-organize.theme"))?.nonce,
  )).toBe(nonce);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByLabel("Describe the week").fill(`no classes before 10am, Fridays off, ${marker}`);
  await page.getByRole("button", { name: "Read that into preferences" }).click();
  await expect(page.getByText(/No classes before/)).toBeVisible();
  expect(await page.locator("html").getAttribute("data-policy-violation")).toBeNull();

  const next = await page.reload();
  const nextPolicy = next!.headers()["content-security-policy"];
  expect(nextPolicy).toContain("'nonce-");
  expect(nextPolicy).not.toContain(`'nonce-${nonce}'`);
  expect(unexpected).toEqual([]);
});

test("missing fonts and static assets get the page policy", async ({ request }) => {
  for (const path of ["/standard_fonts/missing", "/_next/static/missing"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(404);
    const policy = response.headers()["content-security-policy"];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("'nonce-");
    expect(policy).toContain("frame-ancestors 'none'");
  }
});

test("worker scripts and API data have independent response policies", async ({ request }) => {
  for (const path of ["/sw.js", "/pdf.worker.min.mjs"]) {
    const response = await request.head(path);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-security-policy"]).toContain("connect-src 'self'");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  }
  const api = await request.get("/api/push/vapid");
  expect(api.ok()).toBe(true);
  expect(api.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(api.headers()["x-content-type-options"]).toBe("nosniff");
});

for (const marker of ["private-query-fixture", "smith1234"]) {
  test(`free-form searches stay out of requests, history URLs and stored backups (${marker})`, async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes(marker) || request.postData()?.includes(marker)) requests.push(request.method());
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
    await page.getByLabel("Search courses").fill(marker);
    await page.getByLabel("Search courses").press("Enter");
    await expect(page.getByPlaceholder("fundies, orgo, CS 3000, 12345")).toHaveValue(marker);
    expect(page.url()).not.toContain(marker);
    expect(requests).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("term-organize.user.v1"))).not.toContain(marker);
  });
}
