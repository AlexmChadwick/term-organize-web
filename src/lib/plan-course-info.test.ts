import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CatalogIndex } from "@/lib/catalog-index";
import { CourseInfoRepository, courseInfoFromLoaded } from "@/lib/course-info";
import { declareEquivalence, planCourseKeys } from "@/lib/degree/suggestions";
import { course, emptyPlan } from "@/lib/degree/swift-fixtures";
import { loadCourseFacts, promptsForPlan } from "@/lib/plan-course-info";

afterEach(() => { vi.unstubAllGlobals(); });

it("sends only catalog keys and flags, then compares plan titles and declarations locally", async () => {
  const plan = emptyPlan("Private plan");
  plan.studentName = "TEST ONLY";
  plan.studentID = "ID-FIXTURE";
  const retired = course("IS 4300", 4, "Human Computer Interaction");
  const current = course("CS 2484", 4, "Principles of Human-Computer Interaction");
  plan.completed = [retired, current];
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    courses: [
      { id: "IS 4300", kind: "notFound", evidence: { suggestions: [], dependents: 0 } },
      { id: "CS 2484", kind: "notFound", evidence: null },
    ],
  }));
  vi.stubGlobal("fetch", fetcher);
  const keys = planCourseKeys(plan).map((key) => ({ ...key, note: "LOCAL-NOTE" }));
  const facts = await loadCourseFacts({ keys, attributes: false, suggest: true });
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    keys: [retired.key, current.key], attributes: false, suggest: true,
  });
  const prompts = () => promptsForPlan({ plan, facts, listed: [] }).forPlanCourses;
  expect(prompts()).toMatchObject([{ course: retired.key, countsAs: current.key }]);
  declareEquivalence(plan, retired.key!, current.key!, "LOCAL-NOTE");
  expect(prompts()).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("looks past a stored course whose corequisite read is still pending", async () => {
  const target = { subject: "CS", number: "3000" };
  const stored = (term: string, pending: boolean) => CatalogIndex.build({
    version: 1, term: { code: term, bannerDescription: "Semester" }, generatedAt: 1, sectionsUpdatedAt: 1,
    subjects: [], attributes: [], campuses: [], sections: [],
    courses: [{
      ...target, title: `Title ${term}`, description: "", minCredits: 4, maxCredits: 4, attributes: [], postreqs: [],
      specialTopics: false, detailsLoaded: true, prereqs: null, coreqs: null,
      ...(pending ? { pendingRequisites: { prereqCRNs: [], coreqs: true } } : {}),
    }],
  });
  const newer = stored("202730", true);
  expect(courseInfoFromLoaded(target, [newer])).toBeNull();
  expect(courseInfoFromLoaded(target, [newer, stored("202710", false)])?.sourceTerm).toBe("202710");

  const catalogEntry = vi.fn(async () => null);
  const repository = new CourseInfoRepository({
    fetcher: { terms: async () => [{ code: "202730", bannerDescription: "Spring 2027 Semester" }], catalogEntry },
    directory: path.join(tmpdir(), `term-organize-pending-coreqs-${process.pid}`),
  });
  await repository.lookupOne(target, [newer]);
  expect(catalogEntry).toHaveBeenCalledTimes(1);
  repository.clear();
});
