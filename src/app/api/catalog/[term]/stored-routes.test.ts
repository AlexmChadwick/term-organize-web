/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourseSection, TermCatalog } from "@/lib/models";

const DIRTY = ["ok@northeastern.edu", "stu@husky.neu.edu", "ext@gmail.com", "trail@neu.edu.", "ok@neu.edu ext@gmail.com", "gus@northeaſtern.edu"];
const EXPECTED = ["ok@northeastern.edu", undefined, undefined, undefined, "ok@neu.edu", undefined];

function dirtyCatalog(code: string): TermCatalog {
  return {
    version: 1,
    term: { code, bannerDescription: "Test" },
    generatedAt: 1,
    sectionsUpdatedAt: 1,
    courses: [],
    sections: [{ instructors: DIRTY.map((email, index) => ({ name: `P${index}`, primary: index === 0, email })), meetings: [] } as unknown as CourseSection],
    subjects: [],
    attributes: [],
    campuses: [],
  };
}

function emails(catalog: TermCatalog): (string | null | undefined)[] {
  return (catalog.sections[0]?.instructors ?? []).map((instructor) => instructor.email);
}

let dir: string;

function writeBuilt(code: string) {
  writeFileSync(path.join(dir, "data", "built", `term-${code}.json`), JSON.stringify(dirtyCatalog(code)));
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "catalog-routes-"));
  mkdirSync(path.join(dir, "data", "built"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/catalog/[term]", () => {
  it("returns only exact institutional emails from a dirty stored catalog", async () => {
    writeBuilt("209921");
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/catalog/209921"), { params: Promise.resolve({ term: "209921" }) });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(emails(JSON.parse(text) as TermCatalog)).toEqual(EXPECTED);
    expect(text).not.toMatch(/husky|gmail|northeaſtern|neu\.edu\./);
  });

  it("answers 404 when no catalog is stored", async () => {
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/catalog/209922"), { params: Promise.resolve({ term: "209922" }) });
    expect(response.status).toBe(404);
  });
});

describe("POST /api/catalog/[term]/details", () => {
  it("returns only exact institutional emails from a dirty stored catalog", async () => {
    writeBuilt("209923");
    const { POST } = await import("./details/route");
    const response = await POST(new Request("http://localhost/api/catalog/209923/details", { method: "POST" }), { params: Promise.resolve({ term: "209923" }) });
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as { filled: number; remaining: number; catalog: TermCatalog };
    expect(body.remaining).toBe(0);
    expect(emails(body.catalog)).toEqual(EXPECTED);
    expect(text).not.toMatch(/husky|gmail|northeaſtern|neu\.edu\./);
  });
});
