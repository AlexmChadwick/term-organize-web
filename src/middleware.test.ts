import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { middleware } from "./middleware";

afterEach(() => vi.unstubAllEnvs());

function pagePolicy() {
  const response = middleware(new NextRequest("http://localhost/schedule"));
  const value = response.headers.get("Content-Security-Policy")!;
  return value.split("; ").map((directive) => directive.split(" "));
}

describe("planner content policy", () => {
  it("uses a fresh script nonce on every production page", () => {
    vi.stubEnv("NODE_ENV", "production");
    const first = pagePolicy();
    const scripts = first.find(([name]) => name === "script-src");
    expect(scripts).toEqual(["script-src", "'self'", expect.stringMatching(/^'nonce-[A-Za-z0-9+/]{24}'$/), "'strict-dynamic'"]);
    expect(pagePolicy().find(([name]) => name === "script-src")).not.toEqual(scripts);
    expect(first).toContainEqual(["script-src-attr", "'none'"]);
    expect(first).toContainEqual(["default-src", "'none'"]);
    expect(first).toContainEqual(["worker-src", "'self'"]);
    expect(first).toContainEqual(["connect-src", "'self'"]);
    expect(first).toContainEqual(["frame-ancestors", "'none'"]);
    expect(first).toContainEqual(["object-src", "'none'"]);
    expect(first).toContainEqual(["base-uri", "'none'"]);
    expect(first).toContainEqual(["form-action", "'self'"]);
  });

  it("allows evaluation for the development bundler only", () => {
    vi.stubEnv("NODE_ENV", "development");
    const policy = pagePolicy();
    expect(policy.find(([name]) => name === "script-src")).toContain("'unsafe-eval'");
    expect(policy).toContainEqual(["connect-src", "'self'"]);
  });
});
