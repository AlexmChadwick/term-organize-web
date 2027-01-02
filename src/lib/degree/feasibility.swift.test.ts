import { describe, expect, it } from "vitest";
import { dayMask } from "../models";
import { assessPlan, bannerCode, combinationFits, finishWarning, hasEnded, type SectionTime } from "./feasibility";
import { OfferingHistory } from "./reordering";
import { course, emptyPlan, term } from "./swift-fixtures";

const now = 1_750_000_000_000;
const history = OfferingHistory.fromJSON({
  checkedTerms: ["202710", "202650", "202630", "202610", "202550", "202530", "202510"],
  checkedKeys: ["CS 3386", "CS 4100"],
  offered: { "CS 3386": ["202710", "202610"], "CS 4100": ["202630", "202710"] },
});
const spring = term("s", "spring", 2027, [course("CS 3386")]);
const fall = term("f", "fall", 2027, [course("CS 4100")]);
const plan = { ...emptyPlan(), terms: [fall, spring] };
const finish = { kind: "after", termID: "f", summaryLine: "" } as const;

function section(crn: string, day = 1): SectionTime {
  return { crn, weekly: [{ kind: "Class", days: dayMask([day]), start: 600, end: 660 }] };
}

describe("DegreePlanFeasibility", () => {
  it("distinguishes a seasonal prediction from missing history and skips empty and past semesters", () => {
    const other = term("u", "winter", 2028, [course("CS 3386"), course("CS 3000")]);
    const terms = [...plan.terms, other, term("e", "fall", 2030), term("p", "spring", 2020, [course("CS 3386")])];
    const reports = assessPlan({ ...plan, terms }, new Map(), history, now);
    expect(reports.map((r) => r.termID)).toEqual(["s", "f", "u"]);
    expect(reports[0].problems[0]).toMatchObject({ kind: "prediction", text: expect.stringContaining("CS 3386") });
    expect(reports[0].coursesToMove).toEqual([spring.courses[0].id]);
    expect(reports[1].problems).toEqual([]);
    expect(reports[2]).toMatchObject({ problems: [], source: "unknown" });
    expect(finishWarning(reports, plan, finish)).toBe("Spring 2027 may need changes.");
  });

  it("uses the semester's own catalog even when history says otherwise", () => {
    const reports = assessPlan(plan, new Map([
      ["202730", new Map([["CS 3386", [section("1")]]])], ["202810", new Map()],
    ]), history, now);
    expect(reports[0].problems).toEqual([]);
    expect(reports[1].problems[0]).toMatchObject({ kind: "catalog", text: "CS 4100 isn't offered in Fall 2027." });
    expect(finishWarning(reports, plan, null)).toBe("Fall 2027 can't be taken as planned.");
    expect(finishWarning(reports, plan, { ...finish, termID: "s" })).toBeNull();
    expect(finishWarning(reports, plan, { kind: "completed", summaryLine: "" })).toBeNull();
  });

  it("names both sides of a clash and chooses the first row in plan order", () => {
    const rows = [course("CS 3000"), course("MATH 2331")];
    const sections = new Map([["CS 3000", [section("1")]], ["MATH 2331", [section("2")]]]);
    const check = () => assessPlan({ ...plan, terms: [{ ...spring, courses: rows }] }, new Map([["202730", sections]]), history, now)[0];
    expect(check().problems[0].text).toContain("CS 3000 overlaps MATH 2331");
    expect(check().coursesToMove).toEqual([rows[0].id]);
    sections.set("MATH 2331", [section("2", 2)]);
    expect(check().problems).toEqual([]);
    sections.set("MATH 2331", [section("2"), { crn: "3", weekly: [] }]);
    expect(check().problems).toEqual([]);
  });

  it("finds the smallest removal across multiple conflicts and preserves row identity", () => {
    const rows = [course("CS 3000"), course("CS 3000"), course("CS 4100"), course("CS 3500")];
    const sections = new Map([["CS 3000", [section("1")]], ["CS 4100", [section("2", 2)]], ["CS 3500", [section("3", 2)]]]);
    const [report] = assessPlan({ ...plan, terms: [{ ...spring, courses: rows }] }, new Map([["202730", sections]]), history, now);
    expect(report.coursesToMove).toEqual([rows[0].id, rows[2].id]);
  });

  it("flags both joinable classes before a single started class that overlaps both", () => {
    const full = term("full", "summerFull", 2027, [course("CS 3500")]);
    const b = term("b", "summerB", 2027, [course("CS 4500"), course("CS 4600")]);
    const whole = section("1");
    whole.weekly.push(...section("1", 2).weekly);
    const catalogs = new Map([
      ["202750", new Map([["CS 3500", [whole]]])],
      ["202760", new Map([["CS 4500", [section("2")]], ["CS 4600", [section("3", 2)]]])],
    ]);
    const assess = (date: string) => assessPlan({ ...plan, terms: [b, full] }, catalogs, history, Date.parse(date));
    expect(assess("2027-05-14T12:00:00Z")[0].coursesToMove).toEqual([full.courses[0].id]);
    const [started, active] = assess("2027-05-20T12:00:00Z");
    expect(started.problems).toEqual([]);
    expect(active.problems).toEqual([expect.objectContaining({ kind: "clash", move: b.courses.map((r) => r.id) })]);
  });

  it("checks whole combinations, date windows, distinct sections and search exhaustion", () => {
    const groups = ["1", "2", "3"].map((id) => [section(id), section(id + "a", 2)]);
    expect(combinationFits(groups)).toBe(false);
    expect(combinationFits(groups, { remaining: 1 })).toBeNull();
    expect(combinationFits([[{ crn: "1", weekly: [] }], [{ crn: "1", weekly: [] }]])).toBe(false);
    const first = section("1");
    first.weekly[0].endDate = "2027-02-15";
    const second = section("2");
    second.weekly[0].startDate = "2027-02-16";
    expect(combinationFits([[first], [second]])).toBe(true);
  });

  it("keeps a co-op and four credits of classes, including fractional credits", () => {
    const rows = [course("COOP 3946", 0), course("CS 4100"), course("CS 3386", 0.5)];
    const check = () => assessPlan({ ...plan, terms: [{ ...spring, courses: rows }] }, new Map(), OfferingHistory.empty(), now)[0];
    expect(check().coursesToMove).toEqual([rows[2].id]);
    rows[0] = course("EX 1000", 2, "Cooperative Education");
    expect(check().problems[0].kind).toBe("coop");
    rows[1].credits = 3.5;
    expect(check().problems).toEqual([]);
  });

  it("keeps summer sessions separate and uses the campus end of day", () => {
    expect(bannerCode(fall)).toBe("202810");
    expect(bannerCode(term("a", "summerA", 2027))).toBe("202740");
    expect(bannerCode(term("b", "summerB", 2027))).toBe("202760");
    expect(hasEnded(spring, Date.parse("2027-05-01T03:59:59Z"))).toBe(false);
    expect(hasEnded(spring, Date.parse("2027-05-01T04:00:00Z"))).toBe(true);
  });

  it("counts full Summer credits in each half without combining the two halves", () => {
    const a = term("a", "summerA", 2027, [course("CS 3000", 8)]);
    const full = term("full", "summerFull", 2027, [course("CS 3500", 12)]);
    const b = term("b", "summerB", 2027, [course("CS 4500", 8)]);
    const check = () => assessPlan({ ...plan, terms: [a, full, b] }, new Map(), OfferingHistory.empty(), now);
    expect(check().flatMap((r) => r.problems)).toEqual([]);
    b.courses[0].credits = 9;
    expect(check().flatMap((r) => r.problems)).toMatchObject([{ kind: "credits", move: [b.courses[0].id] }]);
  });

  it("never checks a co-op row against the catalog or the offering history", () => {
    const rows = [course("COOP 3945", 0), course("CS 4100")];
    const sections = new Map([["CS 4100", [section("1")]], ["CS 3386", [section("2", 2)]]]);
    const catalogs = new Map([["202730", sections]]);
    const [report] = assessPlan({ ...plan, terms: [{ ...spring, courses: rows }] }, catalogs, history, now);
    expect(report.problems).toEqual([]);
    // The co-op credit limit still applies to the classes alongside it.
    const heavy = [course("COOP 3945", 0), course("CS 4100"), course("CS 3386", 2)];
    const [over] = assessPlan({ ...plan, terms: [{ ...spring, courses: heavy }] }, catalogs, history, now);
    expect(over.problems.map((p) => p.kind)).toEqual(["coop"]);
    // Checked history without the co-op row is not a prediction either.
    const coopHistory = OfferingHistory.fromJSON({
      checkedTerms: ["202710", "202630"],
      checkedKeys: ["COOP 3945", "CS 4100"],
      offered: { "COOP 3945": [], "CS 4100": ["202630"] },
    });
    const [predicted] = assessPlan({ ...plan, terms: [{ ...spring, courses: rows }] }, new Map(), coopHistory, now);
    expect(predicted.problems).toEqual([]);
  });

  it("checks both COOP 0601 seminar times without imposing the co-op credit cap", () => {
    const seminar = course("COOP 0601", 0, "Professional Communication: Writing, Speaking, and Collaboration");
    const rows = [seminar, course("CS 3500"), course("CS 4500")];
    const terms = [term("f", "fall", 2026, rows)];
    const wednesday = (start: number, end: number) => [{ kind: "Class", days: dayMask([3]), start, end }];
    const midday = wednesday(705, 805);
    const evening = wednesday(1080, 1140);
    const sections = new Map<string, SectionTime[]>([
      ["COOP 0601", [{ crn: "25050", weekly: midday }, { crn: "25052", weekly: evening }]],
      ["CS 3500", [{ crn: "1", weekly: midday }]],
      ["CS 4500", [{ crn: "2", weekly: evening }]],
    ]);
    const check = () => assessPlan({ ...plan, terms }, new Map([["202710", sections]]), history, now)[0];
    expect(check().problems).toMatchObject([{ kind: "clash", move: [seminar.id] }]);
    sections.set("CS 4500", [section("2")]);
    expect(check().problems).toEqual([]);
  });

  it.each([
    ["COOP 0601", 0, ""],
    ["ENCP 6100", 1, "Introduction to Cooperative Education"],
  ] as const)("checks the catalog and offering history for the classroom course %s", (code, credits, title) => {
    const row = course(code, credits, title);
    const degree = { ...plan, terms: [term("s", "spring", 2027, [row])] };
    const offerings = OfferingHistory.fromJSON({
      checkedTerms: ["202710", "202630"], checkedKeys: [code], offered: { [code]: ["202710"] },
    });
    const [catalog] = assessPlan(degree, new Map([["202730", new Map()]]), offerings, now);
    expect(catalog.problems).toMatchObject([{ kind: "catalog", move: [row.id] }]);
    const [predicted] = assessPlan(degree, new Map(), offerings, now);
    expect(predicted.problems).toMatchObject([{ kind: "prediction", move: [row.id] }]);
  });
});
