import { describe, expect, it } from "vitest";
import { dayMask, reqAnd, reqCourse } from "../models";
import type { DegreePlanTerm, PlanSeason, ProgramRequirements, RequirementRule } from "../requirements";
import { gatherCandidates } from "./alternatives";
import { bannerCode, sessionsFit, type SectionTime } from "./feasibility";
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

function input(terms: DegreePlanTerm[], offered: Record<string, string[]>, requirements: ProgramRequirements | null = null, now = 1_750_000_000_000, checkedTerms?: string[]): ReorganizationInput {
  const plan = { ...emptyPlan(), terms };
  return {
    plan, now, catalogs: new Map(), requisites: new Map(), equivalences: [], requirements,
    attributes: EMPTY_ATTRIBUTES,
    candidates: gatherCandidates(plan, requirements, EMPTY_ATTRIBUTES, new Map(), () => ({ minCredits: 4, maxCredits: 4 })),
    history: { checkedTerms: checkedTerms ?? [...fall, ...spring, ...summer].sort().reverse(), checkedKeys: Object.keys(offered), offered },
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

// The first Monday choice conflicts with every CS 4000 section. Trying the
// 50 * 50 * 50 combinations exceeds the budget before reaching Tuesday.
function largeCatalog() {
  const meeting = (day: number, start = 600, end = 660) => [{ kind: "Class", days: dayMask([day]), start, end }];
  const many = (prefix: string, weekly: SectionTime["weekly"] = []) =>
    Array.from({ length: 50 }, (_, i) => ({ crn: prefix + i, weekly }));
  return new Map<string, SectionTime[]>([
    ["CS 1000", [{ crn: "1", weekly: meeting(1) }, { crn: "2", weekly: meeting(2) }]],
    ["CS 2000", many("a")],
    ["CS 3000", many("b")],
    ["CS 4000", many("c", meeting(1, 630))],
    ["CS 5000", [{ crn: "3", weekly: meeting(1, 600, 630) }]],
  ]);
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

  it("moves a dependent when only its own term requires the displaced course", () => {
    const ctx = input([semester("fall", ["CS 3500"], 2026), semester("spring", ["CS 4500"]), semester("fall", [])],
      { "CS 3500": spring, "CS 4500": both });
    ctx.requisites.set("CS 4500", {
      prereqs: null,
      byTerm: new Map([["202710", { prereqs: null }], ["202730", { prereqs: reqCourse(key("CS 3500")) }]]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 4500"], ["CS 3500"], []]);
    expect(found.changes[1].reason).toBe("Spring 2027 lists prerequisites for CS 4500. Fall 2026 lists none.");
  });

  it("explains a swap using the different prerequisites in the two semesters", () => {
    const ctx = input([semester("fall", ["CS 9000"]), semester("spring", ["CS 4500"], 2028)],
      { "CS 9000": spring, "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      byTerm: new Map([
        ["202810", { prereqs: reqCourse(key("CS 1200")) }],
        ["202830", { prereqs: reqCourse(key("CS 9000")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 4500"], ["CS 9000"]]);
    expect(found.changes[1].reason).toBe("Spring 2028 and Fall 2027 list different prerequisites for CS 4500.");
  });

  it("explains the missing corequisite when the prerequisite is already met", () => {
    const ctx = input([semester("fall", ["CS 1000"]), semester("spring", ["CS 3000"], 2028), semester("fall", ["CS 3001"], 2028)],
      { "CS 1000": fall, "CS 3000": both, "CS 3001": fall });
    ctx.requisites.set("CS 3000", { prereqs: reqCourse(key("CS 1000")), coreqs: reqCourse(key("CS 3001")) });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 1000"], [], ["CS 3001", "CS 3000"]]);
    expect(found.changes[0].reason).toBe("CS 3000 needs its corequisites by Fall 2028.");
  });

  it("keeps the earlier semester wording when the original prerequisite is met at the destination", () => {
    const ctx = input([semester("spring", ["CS 1000", "CS 4500"])], { "CS 1000": both, "CS 4500": both });
    ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 1000")) });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 1000"], ["CS 4500"]]);
    expect(found.changes[0].reason).toBe("CS 4500 needs its prerequisites in an earlier semester.");
    expect(found.delay).toBe("CS 4500 needs CS 1000 in an earlier semester.");
  });

  it("says the semesters list different prerequisites when the original one is absent from the plan", () => {
    const ctx = input([semester("spring", ["CS 4500"]), semester("fall", [])], { "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      byTerm: new Map([
        ["202730", { prereqs: reqCourse(key("CS 9000")) }],
        ["202810", { prereqs: reqCourse(key("CS 1200")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"]]);
    expect(found.changes[0].reason).toBe("Spring 2027 and Fall 2027 list different prerequisites for CS 4500.");
    expect(found.delay).toBeNull();
  });

  it("reports missing destination requisites instead of claiming different prerequisites", () => {
    const ctx = input([semester("spring", ["CS 4500"]), semester("fall", [])], { "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      prereqs: reqCourse(key("CS 1200")),
      byTerm: new Map([
        ["202710", { prereqs: reqCourse(key("CS 1200")) }],
        ["202730", { prereqs: reqCourse(key("CS 9000")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"]]);
    expect(found.changes[0].reason).toBe("Spring 2027 lists prerequisites this plan does not meet. Fall 2027 requisites are not available yet.");
    expect(found.delay).toBeNull();
    expect(found.uncertain).toContain("CS 4500");
  });

  it("reports missing destination requisites when Fall 2027 falls back to Spring 2027", () => {
    const coop = semester("spring", ["COOP 3945", "CS 5010"]);
    coop.courses[0].credits = 0;
    const ctx = input([semester("fall", ["ALY 6980"], 2026), coop, semester("fall", [])],
      { "ALY 6980": both, "CS 5010": both }, null, Date.parse("2026-08-01T12:00:00Z"));
    ctx.plan.completed.push(course("ALY 6015"));
    ctx.requisites.set("ALY 6980", {
      prereqs: reqCourse(key("ALY 6015")),
      byTerm: new Map([
        ["202710", { prereqs: reqCourse(key("ALY 6125")) }],
        ["202730", { prereqs: reqCourse(key("ALY 6015")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["COOP 3945", "CS 5010"], ["ALY 6980"]]);
    expect(found.changes[0].reason).toBe("Fall 2026 lists prerequisites this plan does not meet. Fall 2027 requisites are not available yet.");
    expect(found.uncertain).toContain("ALY 6980");
  });

  it("reports missing destination requisites instead of claiming different corequisites", () => {
    const ctx = input([semester("spring", ["CS 4500"]), semester("fall", [])], { "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      coreqs: reqCourse(key("CS 1200")),
      byTerm: new Map([
        ["202710", { coreqs: reqCourse(key("CS 1200")) }],
        ["202730", { coreqs: reqCourse(key("CS 9000")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"]]);
    expect(found.changes[0].reason).toBe("Spring 2027 lists corequisites this plan does not meet. Fall 2027 requisites are not available yet.");
    expect(found.uncertain).toContain("CS 4500");
  });

  it("says the semesters list different corequisites when the corequisite itself moves later", () => {
    const ctx = input([semester("spring", ["CS 4500", "CS 9000"]), semester("fall", [])], { "CS 4500": both, "CS 9000": [] });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.catalogs.set("202730", new Map([["CS 4500", [{ crn: "1", weekly: [] }]]]));
    ctx.catalogs.set("202830", new Map([["CS 9000", [{ crn: "2", weekly: [] }]]]));
    ctx.requisites.set("CS 4500", {
      byTerm: new Map([
        ["202730", { coreqs: reqCourse(key("CS 9000")) }],
        ["202810", { coreqs: reqCourse(key("CS 1200")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"], ["CS 9000"]]);
    const moved = found.changes.find((change) => change.row.label === "CS 4500");
    expect(moved?.reason).toBe("Spring 2027 and Fall 2027 list different corequisites for CS 4500.");
  });

  it("reports missing destination requisites when a corequisite moves later and the destination has no record", () => {
    const ctx = input([semester("spring", ["CS 4500", "CS 9000"]), semester("fall", [])], { "CS 4500": both, "CS 9000": [] });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.catalogs.set("202730", new Map([["CS 4500", [{ crn: "1", weekly: [] }]]]));
    ctx.catalogs.set("202830", new Map([["CS 9000", [{ crn: "2", weekly: [] }]]]));
    ctx.requisites.set("CS 4500", {
      coreqs: reqCourse(key("CS 1200")),
      byTerm: new Map([
        ["202730", { coreqs: reqCourse(key("CS 9000")) }],
        ["202830", { coreqs: reqCourse(key("CS 1200")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"], ["CS 9000"]]);
    const moved = found.changes.find((change) => change.row.label === "CS 4500");
    expect(moved?.reason).toBe("Spring 2027 lists corequisites not met in Fall 2027. Fall 2027 requisites are not available yet.");
    expect(found.uncertain).toContain("CS 4500");
  });

  it("omits a duplicate delay line when the destination lists no prerequisites", () => {
    const ctx = input([semester("spring", ["CS 4500"]), semester("fall", [])], { "CS 4500": both });
    ctx.requisites.set("CS 4500", {
      byTerm: new Map([
        ["202730", { prereqs: reqCourse(key("CS 9000")) }],
        ["202810", { prereqs: null }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"]]);
    expect(found.changes[0].reason).toBe("Spring 2027 lists prerequisites for CS 4500. Fall 2027 lists none.");
    expect(found.delay).toBeNull();
  });

  it("uses accurate destination wording in the delay line when it differs from the change reason", () => {
    const delayedCtx = input(
      [semester("spring", ["CS 4500"]), semester("fall", ["CS 1000"])],
      { "CS 4500": [], "CS 1000": fall },
    );
    delayedCtx.plan.completed.push(course("CS 1200"));
    delayedCtx.catalogs.set("202730", new Map());
    delayedCtx.catalogs.set("202830", new Map([["CS 4500", [{ crn: "1", weekly: [] }]]]));
    delayedCtx.requisites.set("CS 4500", {
      prereqs: reqCourse(key("CS 1200")),
      byTerm: new Map([
        ["202730", { prereqs: null }],
        ["202810", { prereqs: reqCourse(key("CS 9000")) }],
      ]),
    });
    const found = propose(delayedCtx);
    expect(found.changes[0].to).toMatchObject({ season: "spring", year: 2028 });
    expect(found.delay).toBe("Fall 2027 lists prerequisites not met in Spring 2028. Spring 2028 requisites are not available yet.");
  });

  it("reports missing source requisites when only the destination has a stored record", () => {
    const ctx = input([semester("spring", []), semester("fall", ["CS 4500"])], { "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      prereqs: reqCourse(key("CS 9000")),
      byTerm: new Map([
        ["202710", { prereqs: reqCourse(key("CS 9000")) }],
        ["202730", { prereqs: reqCourse(key("CS 1200")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 4500"], []]);
    expect(found.changes[0].reason).toBe("Fall 2027 requisites are not available yet. Spring 2027 has stored prerequisites for CS 4500.");
  });

  it.each([
    { missing: "prereqs", other: "coreqs", noun: "prerequisites" },
    { missing: "coreqs", other: "prereqs", noun: "corequisites" },
  ] as const)("names $noun when the source has no record and the destination lists only $other", ({ missing, other, noun }) => {
    const ctx = input([semester("spring", []), semester("fall", ["CS 4500"])], { "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      prereqs: missing === "prereqs" ? reqCourse(key("CS 9000")) : null,
      coreqs: missing === "coreqs" ? reqCourse(key("CS 9000")) : null,
      byTerm: new Map([["202730", {
        prereqs: other === "prereqs" ? reqCourse(key("CS 1200")) : null,
        coreqs: other === "coreqs" ? reqCourse(key("CS 1200")) : null,
      }]]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 4500"], []]);
    expect(found.changes[0].reason).toBe(`Fall 2027 requisites are not available yet. Spring 2027 lists no ${noun} for CS 4500.`);
    expect(found.uncertain).toContain("CS 4500");
  });

  it("explains a dependent move when the source lists the moved prerequisite and the destination has no record", () => {
    const ctx = input([semester("fall", ["CS 3500"], 2026), semester("spring", ["CS 4500"]), semester("fall", [])],
      { "CS 3500": spring, "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.catalogs.set("202710", new Map());
    ctx.requisites.set("CS 4500", {
      prereqs: reqCourse(key("CS 1200")),
      byTerm: new Map([["202730", { prereqs: reqCourse(key("CS 3500")) }]]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 3500"], ["CS 4500"]]);
    const moved = found.changes.find((change) => change.row.label === "CS 4500");
    expect(moved?.reason).toBe("Spring 2027 lists CS 3500 as a prerequisite for CS 4500. Fall 2027 requisites are not available yet.");
    expect(found.delay).toBe("CS 4500 needs CS 3500 in an earlier semester.");
    expect(found.uncertain).toContain("CS 4500");
  });

  it("says the semesters list different prerequisites when the original one stays in the destination semester", () => {
    const ctx = input([semester("spring", ["CS 4500"]), semester("fall", ["CS 9000"])], { "CS 4500": both, "CS 9000": fall });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      byTerm: new Map([
        ["202730", { prereqs: reqCourse(key("CS 9000")) }],
        ["202810", { prereqs: reqCourse(key("CS 1200")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 9000", "CS 4500"]]);
    expect(found.changes[0].reason).toBe("Spring 2027 and Fall 2027 list different prerequisites for CS 4500.");
  });

  it("says the semesters list different corequisites when the original one is absent from the plan", () => {
    const ctx = input([semester("spring", ["CS 4500"]), semester("fall", [])], { "CS 4500": both });
    ctx.plan.completed.push(course("CS 1200"));
    ctx.requisites.set("CS 4500", {
      byTerm: new Map([
        ["202730", { coreqs: reqCourse(key("CS 9000")) }],
        ["202810", { coreqs: reqCourse(key("CS 1200")) }],
      ]),
    });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 4500"]]);
    expect(found.changes[0].reason).toBe("Spring 2027 and Fall 2027 list different corequisites for CS 4500.");
  });

  it("rejects an offered destination with its own missing corequisite", () => {
    const ctx = input([semester("spring", ["CS 3500"]), semester("fall", ["CS 4100"])], { "CS 3500": fall, "CS 4100": fall });
    ctx.requisites.set("CS 3500", {
      coreqs: null,
      byTerm: new Map([["202810", { coreqs: reqCourse(key("CS 3501")) }]]),
    });
    expect(propose(ctx).changes[0].to).toMatchObject({ season: "fall", year: 2028 });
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

  it.each([1, null])("never counts an absent alternative as four hours when course facts say %s", (hours) => {
    const req = programWith([{
      id: "choose", label: "Choose one", notes: [],
      kind: { type: "choose", count: 1, options: ["CY 2550", "CY 3740"].map((code) => ({ alternatives: [[key(code)]] })), ranges: [] },
    }]);
    req.totalHours = 4;
    const ctx = input([semester("spring", ["CY 2550"])], { "CY 2550": fall, "CY 3740": spring }, req);
    ctx.candidates = gatherCandidates(ctx.plan, req, ctx.attributes, new Map(), () => ({ minCredits: hours, maxCredits: hours }));
    const delayed = propose(ctx);
    expect(delayed.codes).toEqual([[], ["CY 2550"]]);
    expect(delayed.proposed.terms[1].courses[0].credits).toBe(4);

    req.totalHours = 1;
    const accepted = propose(ctx);
    if (hours == null) expect(accepted.codes).toEqual([[], ["CY 2550"]]);
    else expect(accepted.proposed.terms[0].courses[0]).toMatchObject({ label: "CY 3740", credits: 1 });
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
      if (kind.type === "choose") {
        expect(found.proposed.terms[0].courses[0]).toMatchObject({ label: "CS 4100", credits: 2, creditLow: 2, creditHigh: 4 });
      } else {
        // The low end of the range no longer satisfies the four-hour elective, so the course moves instead.
        expect(found.codes).toEqual([[], ["CS 3000"]]);
      }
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

  it("preserves an inconclusive section check for overlapping sessions", () => {
    const full = semester("summerFull", ["CS 1000", "CS 2000", "CS 3000"]);
    const b = semester("summerB", ["CS 4000"]);
    const catalogs = new Map([["202750", largeCatalog()], ["202760", largeCatalog()]]);
    expect(sessionsFit(b, [full, b], catalogs)).toBeNull();
  });

  it("stops at the section limit instead of skipping a possible placement for a later term", () => {
    const ctx = input([semester("spring", ["CS 4000"]), semester("fall", ["CS 1000", "CS 2000", "CS 3000"])],
      { "CS 4000": fall });
    ctx.catalogs.set("202810", largeCatalog());
    expect(reorganize(ctx).kind).toBe("limit");
  });

  it("reports the section limit when rechecking fixed classes alongside a co-op", () => {
    // CS 5000 forces Tuesday in the initial check, then the credit cap moves it out.
    const rows = ["CS 1000", "CS 2000", "CS 3000", "CS 4000", "CS 5000"].map((code) => course(code, 1));
    const coop = term("coop", "spring", 2027, [course("COOP 3945", 0), ...rows]);
    const ctx = input([coop, semester("fall", [])], { "CS 5000": fall });
    ctx.catalogs.set("202730", largeCatalog());
    expect(reorganize(ctx).kind).toBe("limit");
  });

  it("never treats a co-op row as missing from a catalog or its offering history", () => {
    const offered = { "COOP 3945": [], "CS 3386": fall, "CS 4100": spring };
    const terms = () => {
      const coop = semester("spring", ["COOP 3945"]);
      coop.courses[0].credits = 0;
      return [coop, semester("fall", ["CS 3386", "CS 4100"])];
    };
    // A loaded catalog without the co-op row must not block a move in another semester.
    const cataloged = input(terms(), offered);
    cataloged.catalogs.set("202730", new Map([["CS 4100", [{ crn: "1", weekly: [] }]]]));
    const proposal = propose(cataloged);
    expect(proposal.codes).toEqual([["COOP 3945", "CS 4100"], ["CS 3386"]]);
    expect(proposal.uncertain).not.toContain("COOP 3945");
    // Checked history without the co-op row is not a prediction either.
    expect(propose(input(terms(), offered)).codes).toEqual([["COOP 3945", "CS 4100"], ["CS 3386"]]);
  });

  it("moves an unavailable COOP 0601 seminar while keeping work experience fixed", () => {
    const rows = [course("COOP 3945", 0), course("COOP 0601", 0)];
    const ctx = input([term("s", "spring", 2027, rows), semester("fall", [])], { "COOP 0601": fall });
    expect(propose(ctx).codes).toEqual([["COOP 3945"], ["COOP 0601"]]);
  });

  it("does not sequence prerequisites across overlapping summer sessions", () => {
    // History says nothing is offered anywhere; the catalogs pin the summer 2027 sessions.
    const checked = ["202730", "202740", "202750", "202760", "202810", "202830", "202840", "202850", "202860"];
    const summerContext = (sessions: Record<string, string[]>) => {
      const ctx = input([semester("spring", ["CS 3500", "CS 4500"])], { "CS 3500": [], "CS 4500": [] }, null, 1_750_000_000_000, checked);
      ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 3500")) });
      for (const [code, courses] of Object.entries(sessions)) {
        const sections = new Map<string, SectionTime[]>();
        courses.forEach((id, index) => sections.set(id, [{ crn: `${code}-${index}`, weekly: [] }]));
        ctx.catalogs.set(code, sections);
      }
      return ctx;
    };
    const both = ["CS 3500", "CS 4500"];
    // Summer A and full Summer both start in May, so A then full cannot meet a prerequisite.
    expect(reorganize(summerContext({ "202730": [], "202740": both, "202750": both, "202760": [] })).kind).toBe("unavailable");
    // Full Summer overlaps Summer B, so full then B cannot either.
    expect(reorganize(summerContext({ "202730": [], "202740": [], "202750": both, "202760": both })).kind).toBe("unavailable");
    // Summer A then Summer B are consecutive sessions and do work.
    const found = propose(summerContext({ "202730": [], "202740": both, "202750": [], "202760": both }));
    expect(found.codes).toEqual([[], ["CS 3500"], ["CS 4500"]]);
    expect(found.proposed.terms.map((t) => t.season)).toEqual(["spring", "summerA", "summerB"]);
  });

  it("keeps a semester that is under way fixed and out of the destinations", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    const ctx = input([semester("fall", ["CS 3000"], 2026), semester("spring", ["CS 3386"]), semester("fall", ["CS 4100"])],
      { "CS 3000": fall, "CS 3386": fall, "CS 4100": fall }, null, now);
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 3000"], [], ["CS 4100", "CS 3386"]]);
    expect(found.changes[0].to.year).toBe(2027);
    expect(found.delay).toBeNull();
  });

  it("stops adding a summer session at the end of the two-week allowance", () => {
    const ctx = input([semester("summerA", ["CS 3500"]), semester("fall", ["CS 4500"])],
      { "CS 3500": summer, "CS 4500": summer }, null, Date.parse("2027-05-15T03:59:59Z"));
    ctx.catalogs.set("202740", new Map([["CS 3500", [{ crn: "1", weekly: [] }]]]));
    expect(propose(ctx).changes[0].to.season).toBe("summerFull");
    ctx.now += 1000;
    expect(propose(ctx).changes[0].to).toMatchObject({ season: "summerB", year: 2027 });
  });

  it("allows corequisites in overlapping sessions in either plan order", () => {
    const ctx = input([semester("summerA", ["CS 3500"]), semester("summerFull", ["CS 3501"])],
      { "CS 3500": summer, "CS 3501": summer });
    ctx.requisites.set("CS 3500", { coreqs: reqCourse(key("CS 3501")) });
    ctx.requisites.set("CS 3501", { coreqs: reqCourse(key("CS 3500")) });
    expect(reorganize(ctx).kind).toBe("unchanged");
  });

  it("repairs a meeting clash already present across Summer A and full Summer", () => {
    const ctx = input([semester("summerA", ["CS 3500"]), semester("summerFull", ["CS 4500"]), semester("fall", [])],
      { "CS 3500": fall, "CS 4500": fall });
    const weekly = [{ kind: "Class", days: dayMask([1]), start: 600, end: 660 }];
    ctx.catalogs.set("202740", new Map([["CS 3500", [{ crn: "1", weekly }]]]));
    ctx.catalogs.set("202750", new Map([["CS 4500", [{ crn: "2", weekly }]]]));
    const found = propose(ctx);
    expect(found.changes[0].to.season).toBe("fall");
    expect(found.changes[0].reason).toContain("overlaps");
  });

  it.each([
    ["summerFull", "summerB", "2027-05-20", ["CS 4500"]],
    ["summerFull", "summerB", "2027-05-20", ["CS 4500", "CS 4600"]],
    ["winter", "spring", "2027-01-16", ["CS 4500"]],
  ] as const)("keeps started %s fixed and repairs %s on %s with %j", (started, active, date, codes) => {
    const fixed = semester(started, ["CS 3500"]);
    const joinable = semester(active, [...codes]);
    const ctx = input([fixed, joinable, semester("fall", [])],
      { "CS 4500": fall, "CS 4600": fall }, null, Date.parse(date + "T12:00:00Z"));
    const weekly = [{ kind: "Class", days: dayMask([1]), start: 600, end: 660 }];
    ctx.catalogs.set(bannerCode(fixed), new Map([["CS 3500", [{ crn: "1", weekly }]]]));
    ctx.catalogs.set(bannerCode(joinable), new Map([["CS 4500", [{ crn: "2", weekly }]]]));
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 3500"], [], codes]);
    expect(found.changes[0].reason).toContain("CS 4500 overlaps CS 3500");
  });

  it("rejects a proposal that leaves a fixed clash in an overlapping session", () => {
    const full = semester("summerFull", ["CS 3500", "CS 3600"]);
    const b = semester("summerB", ["CS 4500", "CS 4600"]);
    const ctx = input([full, b, semester("fall", [])], { "CS 4600": fall }, null, Date.parse("2027-05-20T12:00:00Z"));
    const weekly = [{ kind: "Class", days: dayMask([1]), start: 600, end: 660 }];
    ctx.catalogs.set("202750", new Map([["CS 3500", [{ crn: "1", weekly }]], ["CS 3600", [{ crn: "2", weekly }]]]));
    ctx.catalogs.set("202760", new Map([["CS 4500", [{ crn: "3", weekly: [] }]]]));
    expect(reorganize(ctx).kind).toBe("unavailable");
  });

  it("stops at the section limit when reviewing an overlapping session after a move", () => {
    const full = semester("summerFull", ["CS 1000", "CS 2000"]);
    const b = semester("summerB", ["CS 3000", "CS 4000", "CS 5000"]);
    const ctx = input([full, b, semester("fall", [])], { "CS 5000": fall }, null, Date.parse("2027-05-20T12:00:00Z"));
    ctx.catalogs.set("202750", largeCatalog());
    ctx.catalogs.set("202760", largeCatalog());
    ctx.requisites.set("CS 5000", { prereqs: reqCourse(key("CS 1000")) });
    expect(reorganize(ctx).kind).toBe("limit");
  });

  it("checks full Summer and Summer B together for both ordinary and co-op limits", () => {
    const full = semester("summerFull", ["CS 3500"]);
    const b = semester("summerB", ["CS 4500"]);
    const ctx = input([full, b, semester("fall", [])], { "CS 3500": [...summer, ...fall], "CS 4500": [...summer, ...fall] });
    full.courses[0].credits = 17;
    expect(propose(ctx).changes[0].to.season).toBe("fall");
    full.courses = [course("COOP 3945", 0), course("CS 3500", 1)];
    expect(propose(ctx).changes[0].to.season).toBe("fall");
    b.courses[0].credits = 3;
    expect(reorganize(ctx).kind).toBe("unchanged");
  });

  it("lets A and B reuse time and credits but requires one full Summer section to fit both", () => {
    const a = semester("summerA", ["CS 3500"]);
    const b = semester("summerB", ["CS 4500"]);
    a.courses[0].credits = b.courses[0].credits = 12;
    const section = (day: number, crn = "1") => ({ crn, weekly: [{ kind: "Class", days: dayMask([day]), start: 600, end: 660 }] });
    const ctx = input([semester("spring", ["CS 3000"]), a, b], { "CS 3000": [] });
    ctx.catalogs.set("202740", new Map([["CS 3500", [section(1)]]]));
    ctx.catalogs.set("202750", new Map([["CS 3000", [section(1, "2"), section(2)]]]));
    ctx.catalogs.set("202760", new Map([["CS 4500", [section(1)]]]));
    expect(propose(ctx).changes[0].to.season).toBe("summerFull");
    ctx.catalogs.get("202760")!.set("CS 4500", [section(2)]);
    expect(reorganize(ctx).kind).toBe("unavailable");
  });

  it("blames a delay on the real cause when the prerequisite is already met", () => {
    const heavy = semester("fall", ["CS 6000"], 2027);
    heavy.courses[0].credits = 20;
    const ctx = input([semester("spring", ["CS 3500"]), heavy, semester("spring", ["CS 4500"], 2028)],
      { "CS 3500": spring, "CS 6000": fall, "CS 4500": fall });
    ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 3500")) });
    const found = propose(ctx);
    expect(found.codes).toEqual([["CS 3500"], ["CS 6000"], [], ["CS 4500"]]);
    expect(found.changes[0].reason).toContain("CS 4500 has only been offered in fall");
    expect(found.delay).toBeNull();
  });

  it("names only the unmet part of a prerequisite at the original finish", () => {
    const ctx = input([semester("fall", ["CS 3000"], 2026), semester("spring", ["CS 3500", "CS 4500"])],
      { "CS 3000": fall, "CS 3500": spring, "CS 4500": fall });
    ctx.requisites.set("CS 4500", { prereqs: reqAnd([reqCourse(key("CS 3000")), reqCourse(key("CS 3500"))]) });
    const { delay } = propose(ctx);
    expect(delay).toContain("CS 4500 needs CS 3500");
    expect(delay).not.toContain("CS 3000");
  });

  it("counts Summer A before Summer B for delay reasons as well as placement", () => {
    const ctx = input([semester("summerA", ["CS 3500"]), semester("summerB", ["CS 4500"])],
      { "CS 3500": summer, "CS 4500": fall });
    ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 3500")) });
    const found = propose(ctx);
    expect(found.changes[0].reason).toContain("CS 4500 has only been offered in fall");
    expect(found.delay).toBeNull();
  });

  it.each([false, true])("tries the earliest summer with a trailing empty fall set to %s", (trailing) => {
    const terms = [semester("spring", ["CS 3500"])];
    if (trailing) terms.push(semester("fall", []));
    const ctx = input(terms, { "CS 3500": [...spring, ...summer] });
    ctx.catalogs.set("202730", new Map());
    const found = propose(ctx);
    expect(found.changes[0].to).toMatchObject({ season: "summerA", year: 2027 });
    expect(found.outcome).toBe("Last planned semester is Summer A 2027 instead of Spring 2027.");
  });

  it("checks full Summer before an existing Summer B when extending the finish", () => {
    const ctx = input([semester("spring", ["CS 3500"]), semester("summerB", [])], { "CS 3500": summer });
    ctx.catalogs.set("202740", new Map());
    expect(propose(ctx).changes[0].to.season).toBe("summerFull");
  });

  it.each([
    { empty: [] }, { empty: [2028] }, { empty: [2027, 2028] },
  ])("reaches two consecutive falls with empty fall semesters $empty", ({ empty }) => {
    const terms = [semester("spring", ["CS 1000", "CS 1001"]), ...empty.map((y) => semester("fall", [], y))];
    const ctx = input(terms, { "CS 1000": fall, "CS 1001": fall });
    ctx.requisites.set("CS 1001", { prereqs: reqCourse(key("CS 1000")) });
    const found = propose(ctx);
    expect(found.codes).toEqual([[], ["CS 1000"], ["CS 1001"]]);
    expect(found.proposed.terms.map((t) => t.id)).toEqual(expect.arrayContaining(terms.map((t) => t.id)));
    expect(found.changes.map((c) => [c.to.season, c.to.year])).toEqual([["fall", 2027], ["fall", 2028]]);
  });

  it.each([4, 5])("fits a chain of %i fall and spring courses into the eight new semesters", (length) => {
    const codes = Array.from({ length }, (_, i) => `CS ${1000 + i}`);
    const ctx = input([semester("spring", codes)], Object.fromEntries(codes.map((code) => [code, both])));
    for (let i = 1; i < length; i++) ctx.requisites.set(codes[i], { prereqs: reqCourse(key(codes[i - 1])) });
    const found = propose(ctx);
    expect(found.codes).toEqual(codes.map((code) => [code]));
    expect(found.proposed.terms.map(bannerCode)).toEqual(["202730", "202810", "202830", "202910", "202930"].slice(0, length));
  });

  it("includes full Summer alongside the eighth new semester when an existing fall extends the search", () => {
    const ctx = input([semester("spring", ["CS 1000"]), semester("fall", [])], { "CS 1000": [] });
    ctx.catalogs.set("202950", new Map([["CS 1000", [{ crn: "1", weekly: [] }]]]));
    expect(propose(ctx).changes[0].to).toMatchObject({ season: "summerFull", year: 2029 });
  });

  it("tries full Summer after the eighth new semester when Summer A of that year already exists", () => {
    const ctx = input([semester("spring", ["CS 1000"]), semester("summerA", [], 2029)], { "CS 1000": [] });
    ctx.catalogs.set("202950", new Map([["CS 1000", [{ crn: "1", weekly: [] }]]]));
    expect(propose(ctx).changes[0].to).toMatchObject({ season: "summerFull", year: 2029 });
  });

  it("skips a ninth new semester but still tries an existing later semester", () => {
    const ctx = input([semester("spring", ["CS 1000"])], { "CS 1000": [] });
    ctx.catalogs.set("202940", new Map([["CS 1000", [{ crn: "1", weekly: [] }]]]));
    expect(reorganize(ctx).kind).toBe("unavailable");
    ctx.plan.terms.push(semester("summerA", [], 2030));
    ctx.catalogs.set("203040", new Map([["CS 1000", [{ crn: "2", weekly: [] }]]]));
    expect(propose(ctx).changes[0].to.id).toBe("summerA-2030");
  });

  it("tries an absent spring semester inside the plan before proposing a delay", () => {
    const ctx = input([semester("fall", ["CS 3500"], 2027), semester("fall", ["CS 4100"], 2028)],
      { "CS 3500": spring, "CS 4100": fall });
    const found = propose(ctx);
    expect(found.delay).toBeNull();
    expect(found.codes).toEqual([[], ["CS 3500"], ["CS 4100"]]);
    expect(found.proposed.terms.map((t) => `${t.season} ${t.year}`)).toEqual(["fall 2027", "spring 2028", "fall 2028"]);
  });

  it("uses a missing fall between springs when the prerequisite is met", () => {
    const ctx = input([semester("spring", ["CS 3500"]), semester("spring", ["CS 4500"], 2028)],
      { "CS 3500": spring, "CS 4500": fall });
    ctx.requisites.set("CS 4500", { prereqs: reqCourse(key("CS 3500")) });
    const found = propose(ctx);
    expect(found.changes[0].to).toMatchObject({ season: "fall", year: 2027 });
    expect(found.delay).toBeNull();
  });

  it("prices a variable-credit replacement at Banner's default hours or the low end", () => {
    const range = { subject: "CS", lowest: 4000, highest: 4999, except: [], label: "CS electives" };
    const req = programWith([{ id: "elective", label: "Electives", notes: [], kind: { type: "choose" as const, count: 1, options: [], ranges: [range] } }]);
    const courses = new Map([
      ["CS 4100", { ...key("CS 4100"), title: "CS 4100", description: "", minCredits: 2, maxCredits: 6, defaultCredits: 4, attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true }],
      ["CS 4501", { ...key("CS 4501"), title: "CS 4501", description: "", minCredits: 1, maxCredits: 5, attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true }],
    ]);
    const found = gatherCandidates({ ...emptyPlan(), terms: [semester("spring", ["CS 3000"])] }, req, EMPTY_ATTRIBUTES, courses);
    expect(found.get("CS 4100")).toMatchObject({ credits: 4, creditLow: 2, creditHigh: 6 });
    expect(found.get("CS 4501")).toMatchObject({ credits: 1, creditLow: 1, creditHigh: 5 });
  });
});
