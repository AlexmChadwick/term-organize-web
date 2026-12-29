import { describe, expect, it } from "vitest";
import { dayMask, reqCourse } from "../models";
import type { DegreePlanTerm, PlanSeason, ProgramRequirements, RequirementRule } from "../requirements";
import { gatherCandidates } from "./alternatives";
import { courseAttributes, EMPTY_ATTRIBUTES } from "./nupath";
import { applyChanges, reorganize, type ReorganizationInput } from "./reorganization";
import { course, emptyPlan, key, program, term, year } from "./swift-fixtures";

const fall = ["202710", "202610", "202510"];
const spring = ["202630", "202530"];
const summer = ["202650", "202550"];
const both = [...spring, ...fall];

function semester(season: PlanSeason, codes: string[], y = 2027) {
  return term(`${season}-${y}`, season, y, codes.map((code) => course(code)));
}

function programWith(rules: RequirementRule[]): ProgramRequirements {
  return {
    year, program, courseTitles: {}, fetchedAt: 0,
    sections: [{ id: "sec", title: "Requirements", isConcentration: false, notes: [], groups: [{ id: "g", title: "Security Course", rules, notes: [] }] }],
  };
}

function required(...codes: string[]) {
  return programWith(codes.map((code) => ({
    id: code, label: code, notes: [], hours: 4, kind: { type: "required", option: { alternatives: [[key(code)]] } },
  })));
}

function input(terms: DegreePlanTerm[], offered: Record<string, string[]>, requirements: ProgramRequirements | null = null): ReorganizationInput {
  const plan = { ...emptyPlan(), terms };
  return {
    plan, now: 1_750_000_000_000, catalogs: new Map(), requisites: new Map(), equivalences: [], requirements,
    attributes: EMPTY_ATTRIBUTES, candidates: gatherCandidates(plan, requirements, EMPTY_ATTRIBUTES, new Map()),
    history: { checkedTerms: [...fall, ...spring, ...summer].sort().reverse(), checkedKeys: Object.keys(offered), offered },
  };
}

function propose(ctx: ReorganizationInput) {
  const original = structuredClone(ctx.plan);
  const proposal = reorganize(ctx);
  if (proposal.kind !== "proposal") throw new Error(proposal.kind);
  const proposed = applyChanges(ctx.plan, proposal.changes);
  expect(ctx.plan).toEqual(original);
  return { ...proposal, proposed, codes: proposed.terms.map((t) => t.courses.map((r) => r.label)) };
}

describe("DegreePlanReorganization", () => {
  it("moves a fall-only course without changing the finish or the original plan", () => {
    const ctx = input([semester("spring", ["CS 3386"]), semester("fall", ["CS 4100"])],
      { "CS 3386": fall, "CS 4100": fall }, required("CS 3386", "CS 4100"));
    const found = propose(ctx);
    expect(found.delay).toBeNull();
    expect(found.outcome).toBe("Finishes after Fall 2027, the same as now.");
    expect(found.codes).toEqual([[], ["CS 4100", "CS 3386"]]);
    expect(found.changes[0].reason).toBe("CS 3386 has only been offered in fall, so it moved to Fall 2027.");
  });

  it("moves the first row in a time clash and rejects another loaded term without that course", () => {
    const ctx = input([semester("spring", ["CS 3000", "MATH 2331"]), semester("fall", ["CS 4100"])],
      { "CS 3000": both, "MATH 2331": both, "CS 4100": fall });
    const weekly = [{ kind: "Class", days: dayMask([1]), start: 600, end: 660 }];
    ctx.catalogs.set("202730", new Map([["CS 3000", [{ crn: "1", weekly }]], ["MATH 2331", [{ crn: "2", weekly }]]]));
    const found = propose(ctx);
    expect(found.codes).toEqual([["MATH 2331"], ["CS 4100", "CS 3000"]]);
    expect(found.changes[0].reason).toContain("CS 3000 overlaps MATH 2331");
    ctx.catalogs.set("202810", new Map([["CS 4100", [{ crn: "3", weekly }]]]));
    expect(propose(ctx).changes[0].to.year).toBe(2028);
  });

  it("cascades a prerequisite chain and accepts only the chosen changes", () => {
    const ctx = input([semester("fall", ["CS 3500"], 2026), semester("spring", ["CS 4500"]), semester("fall", ["CS 4100"])],
      { "CS 3500": spring, "CS 4500": both, "CS 4100": fall }, required("CS 3500", "CS 4500", "CS 4100"));
    ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 3500")) });
    const row = ctx.plan.terms[0].courses[0];
    Object.assign(row, { crn: "12345", creditLow: 1, creditHigh: 5, credits: 3.5 });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 3500"], ["CS 4100", "CS 4500"]]);
    expect(found.changes[1].reason).toBe("CS 3500 moved, so CS 4500 moved to Fall 2027 to come after it.");
    const partial = applyChanges(ctx.plan, [found.changes[0]]);
    expect(partial.terms[1].courses.map((r) => r.label)).toEqual(["CS 4500", "CS 3500"]);
    expect(partial.terms[1].courses[1]).toEqual({ ...row, crn: null });
    expect(partial.terms[2].courses).toEqual(ctx.plan.terms[2].courses);
    const stale = structuredClone(ctx.plan);
    stale.terms[1].courses = [];
    expect(applyChanges(stale, found.changes)).toBe(stale);
  });

  it("keeps one class alongside a co-op and moves the other", () => {
    const coop = semester("spring", ["CS 4100", "CS 3386"]);
    coop.courses.unshift(course("COOP 3946", 0));
    const found = propose(input([coop, semester("fall", ["CS 4500"])],
      { "CS 4100": both, "CS 3386": both, "CS 4500": fall }, required("CS 4100", "CS 3386", "CS 4500")));
    expect(found.codes).toEqual([["COOP 3946", "CS 4100"], ["CS 4500", "CS 3386"]]);
    expect(found.changes[0].reason).toContain("Spring 2027 is a co-op term");
  });

  it("swaps a listed elective to avoid a delay, unless it breaks a counted minimum", () => {
    const req = programWith([{
      id: "choose", label: "Choose one", notes: [], hours: 4,
      kind: { type: "choose", count: 1, options: ["CY 2550", "CY 3740"].map((code) => ({ alternatives: [[key(code)]] })), ranges: [] },
    }]);
    const ctx = input([semester("spring", ["CY 2550"])], { "CY 2550": fall, "CY 3740": spring }, req);
    const found = propose(ctx);
    expect(found.codes).toEqual([["CY 3740"]]);
    expect(found.changes[0].reason).toContain("CY 3740 also counts toward Security Course");
    expect(found.delay).toBeNull();
    req.totalHours = 4;
    ctx.candidates.get("CY 3740")!.credits = 2;
    expect(propose(ctx).codes).toEqual([[], ["CY 2550"]]);
  });

  it("keeps a satisfied hour minimum even when another requirement is still missing", () => {
    const req = required("CS 1000", "CS 2000");
    const option = req.sections[0].groups[0].rules[0].kind;
    if (option.type !== "required") throw new Error("Expected a required course");
    option.option.alternatives.push([key("CS 1001")]);
    req.totalHours = 4;
    const ctx = input([semester("spring", ["CS 1000"])], { "CS 1000": fall, "CS 1001": spring }, req);
    ctx.candidates.get("CS 1001")!.credits = 2;
    expect(propose(ctx).codes).toEqual([[], ["CS 1000"]]);
  });

  it("selects in-range courses and general electives with a matching NUpath", () => {
    const range = { subject: "CS", lowest: 3000, highest: 4500, except: [key("CS 3500")], label: "CS electives" };
    const courses = new Map(["CS 3500", "CS 4100", "CS 4501"].map((id) => [id, {
      ...key(id), title: id, description: "", minCredits: 2, maxCredits: 4,
      attributes: id === "CS 4100" ? ["NCND"] : ["NCIC"], postreqs: [], specialTopics: false, detailsLoaded: true,
    }]));
    for (const kind of [
      { type: "choose" as const, count: 1, options: [], ranges: [range] },
      { type: "generalElectives" as const, hours: 4 },
    ]) {
      const req = programWith([{ id: "elective", label: "Electives", notes: [], kind }]);
      const ctx = input([semester("spring", ["CS 3000"])], { "CS 3000": fall, "CS 4100": spring }, req);
      ctx.attributes = courseAttributes({ "CS 3000": ["ND"] });
      ctx.candidates = gatherCandidates(ctx.plan, req, ctx.attributes, courses);
      expect([...ctx.candidates.keys()]).toEqual(["CS 4100"]);
      const found = propose(ctx);
      expect(found.proposed.terms[0].courses[0]).toMatchObject({ label: "CS 4100", credits: 4, creditLow: 2, creditHigh: 4 });
    }
  });

  it("moves only the excess copy and leaves earlier semesters and sibling pins intact", () => {
    const old = semester("fall", ["CS 1000"], 2020);
    const coop = semester("spring", ["COOP 3946", "CS 3000", "CS 3000"]);
    coop.courses[0].credits = 0;
    coop.courses[1].crn = "11111";
    coop.courses[2].crn = "22222";
    const result = propose(input([old, coop, semester("fall", ["CS 4100"])],
      { "CS 1000": [], "CS 3000": both, "CS 4100": fall }));
    expect(result.proposed.terms[0]).toEqual(old);
    expect(result.proposed.terms[1].courses[1]).toEqual(coop.courses[1]);
    expect(result.proposed.terms[2].courses[1]).toEqual({ ...coop.courses[2], crn: null });
  });

  it("adds only the needed summer session before proposing a delay", () => {
    const ctx = input([semester("spring", ["CS 3386"]), semester("fall", ["CS 4100"])],
      { "CS 3386": summer, "CS 4100": fall }, required("CS 3386", "CS 4100"));
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 3386"], ["CS 4100"]]);
    expect(found.proposed.terms[1].season).toBe("summerA");
    expect(found.delay).toBeNull();
  });

  it("explains a later finish when no on-time plan works", () => {
    const ctx = input([semester("spring", ["CS 3500", "CS 4500"])],
      { "CS 3500": spring, "CS 4500": fall }, required("CS 3500", "CS 4500"));
    ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 3500")) });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 3500"], ["CS 4500"]]);
    expect(found.outcome).toBe("Finishes after Fall 2027 instead of Spring 2027.");
    expect(found.delay).toContain("CS 4500 needs CS 3500");
  });

  it("honors concurrent corequisites, declared equivalences and credit caps", () => {
    const ctx = input([semester("spring", ["CS 3500"]), semester("fall", ["CS 4500"])],
      { "CS 3500": both, "CS 4500": both });
    ctx.requisites.set("CS 3500", { coreqs: reqCourse(key("CS 4501")) });
    ctx.plan.courseEquivalences.push({ id: "e", course: key("CS 4500"), countsAs: key("CS 4501"), note: "" });
    expect(propose(ctx).codes).toEqual([[], ["CS 4500", "CS 3500"]]);
    ctx.plan.terms[1].courses.push(course("Free electives", 13));
    expect(propose(ctx).proposed.terms[2].year).toBe(2028);
    ctx.plan.courseEquivalences = [];
    expect(reorganize(ctx).kind).toBe("unavailable");
  });

  it("leaves feasible plans alone and distinguishes inconclusive searches from impossible ones", () => {
    const ctx = input([semester("spring", ["CS 3500"]), semester("fall", ["CS 4100"])], { "CS 3500": spring, "CS 4100": fall });
    expect(reorganize(ctx).kind).toBe("unchanged");
    ctx.history.offered["CS 3500"] = fall;
    expect(reorganize(ctx, 0).kind).toBe("limit");
    ctx.history.offered["CS 3500"] = [];
    expect(reorganize(ctx).kind).toBe("unavailable");
    ctx.plan.terms.push(semester("fall", []));
    expect(reorganize(ctx).kind).toBe("invalid");
  });
});
