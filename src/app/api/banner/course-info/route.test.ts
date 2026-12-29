/** SPDX-License-Identifier: AGPL-3.0-only */

import { beforeEach, expect, it, vi } from "vitest";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { parseDegreePlanText } from "@/lib/degree-format";
import { equivalenceSuggestions } from "@/lib/degree/suggestions";
import { keyId } from "@/lib/models";
import { factsSignature } from "@/lib/plan-course-info";
import { POST } from "./route";

vi.mock("@/lib/course-catalog-lookup", () => ({ lookupCourseCatalog: vi.fn() }));

beforeEach(() => {
  vi.mocked(lookupCourseCatalog).mockReset().mockResolvedValue({
    courses: [], attributes: [], equivalences: [], suggestions: [],
  });
});

async function lookup(body: string) {
  const response = await POST(new Request("http://localhost/api/banner/course-info", { method: "POST", body }));
  expect(response.status).toBe(200);
  return vi.mocked(lookupCourseCatalog).mock.calls[0]![0];
}

const retired = { subject: "CS", number: "3000" };
const program = Array.from({ length: 201 }, (_, i) => ({ subject: "CS", number: String(4000 + i) }));

it("keeps the 200th program title available for suggestions when plan courses are present", async () => {
  const plan = parseDegreePlanText("Completed Courses:\nCS 3000 (4.0 Hours) Edited locally").plan;
  const match = program[199]!;
  const title = "Distributed Database Systems";
  const body = factsSignature({
    keys: [retired], plan, suggest: true, attributes: false, alsoComparing: program,
    catalogTitles: { [keyId(retired)]: title, [keyId(match)]: title },
  });
  expect(body).not.toContain("Edited locally");
  expect(JSON.parse(body)).toMatchObject({ planKeys: [retired], alsoComparing: program.slice(0, 200) });
  const input = await lookup(body);
  const suggestions = equivalenceSuggestions({
    retired, prerequisites: [], isCurrent: () => true, titleCandidates: input.alsoComparing,
    title: (key) => input.catalogTitles[keyId(key)],
  });
  expect(suggestions).toMatchObject([{ candidate: match, similarTitle: title }]);
  expect(input.alsoComparing).toEqual([retired, ...program.slice(0, 200)]);
});

it("validates and caps plan and program comparisons independently", async () => {
  const planKeys = program.map(({ number }) => ({ subject: "DS", number }));
  const input = await lookup(JSON.stringify({
    keys: [retired], suggest: true,
    planKeys: [null, { ...planKeys[0], note: "Private note" }, ...planKeys],
    alsoComparing: [{ subject: "invalid" }, program[0], ...program],
  }));
  expect(input.alsoComparing).toEqual([...planKeys.slice(0, 200), ...program.slice(0, 200)]);
});
