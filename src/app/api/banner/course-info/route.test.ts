/** SPDX-License-Identifier: AGPL-3.0-only */

import { beforeEach, expect, it, vi } from "vitest";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { POST } from "./route";

vi.mock("@/lib/course-catalog-lookup", () => ({ lookupCourseCatalog: vi.fn() }));

beforeEach(() => {
  vi.mocked(lookupCourseCatalog).mockReset().mockResolvedValue({
    courses: [], attributes: [], equivalences: [],
  });
});

async function lookup(body: string) {
  const response = await POST(new Request("http://localhost/api/banner/course-info", { method: "POST", body }));
  expect(response.status).toBe(200);
  return vi.mocked(lookupCourseCatalog).mock.calls[0]![0];
}

it("only passes valid course keys and flags to the catalog", async () => {
  const key = { subject: "CS", number: "3000" };
  const input = await lookup(JSON.stringify({
    keys: [null, { ...key, note: "Private note" }, "CS 3000", "NUID 000000000", { subject: "invalid" }],
    suggest: true, attributes: true, planKeys: [key], catalogTitles: { "CS 3000": "Local title" },
  }));
  expect(input).toEqual({ keys: [key], suggest: true, withAttributes: true });
});

it("limits each lookup to 80 distinct valid course keys", async () => {
  const keys = Array.from({ length: 81 }, (_, i) => ({ subject: "CS", number: String(4000 + i) }));
  const input = await lookup(JSON.stringify({ keys: [null, keys[0], ...keys] }));
  expect(input.keys).toEqual(keys.slice(0, 80));
});

it("looks up only supported catalog codes and drops metadata", async () => {
  const keys = ["STUDENT 123456789", { subject: "NUID", number: "1234" }, "FREE TEXT",
    "math-209m", { subject: "CS", number: "3000", title: "local" }];
  const result = await POST(new Request("https://example.invalid/api/banner/course-info", {
    method: "POST", body: JSON.stringify({ keys, suggest: true }),
  }));
  expect(result.status).toBe(200);
  expect(lookupCourseCatalog).toHaveBeenCalledExactlyOnceWith({
    keys: [{ subject: "MATH", number: "209M" }, { subject: "CS", number: "3000" }],
    withAttributes: false, suggest: true,
  });
});
