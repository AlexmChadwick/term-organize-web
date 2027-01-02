import { describe, expect, it } from "vitest";
import { CPS_ONLY_NOTE, CPS_SOME_NOTE, courseCpsNote, parseRestrictions, sectionIsCpsOnly } from "@/lib/restrictions";

const uc = "CPS - Undergraduate Semester (UC)";

function page(heading: string, values: string[]): string {
  const items = values.map((value) => `<li>${value}</li>`).join("");
  return `<h3>${heading}</h3><ul>${items}</ul>`;
}

describe("section restrictions", () => {
  it("parses must and cannot lists", () => {
    const html = `${page("Must be enrolled in one of the following Levels:", [uc])}${page("Cannot be enrolled in one of the following Colleges:", ["College of Engineering"])}`;
    expect(parseRestrictions(html)).toEqual([
      { kind: "must", category: "Levels", values: [uc] },
      { kind: "cannot", category: "Colleges", values: ["College of Engineering"] },
    ]);
  });

  it("returns null for pages that are not restrictions fragments", () => {
    expect(parseRestrictions("<html><head><title>Error</title></head><body><h1>Your session has expired</h1></body></html>")).toBeNull();
    expect(parseRestrictions("<p>None</p>")).toBeNull();
    expect(parseRestrictions("")).toBeNull();
    expect(parseRestrictions("<p>Not all restrictions are listed for this section.</p>")).toEqual([]);
  });

  it("returns an empty list for the no-restriction markers", () => {
    expect(parseRestrictions("<div>No restriction information available.</div>")).toEqual([]);
    expect(parseRestrictions("<div>This section has no restrictions.</div>")).toEqual([]);
    expect(parseRestrictions("<div>NO RESTRICTION</div>")).toEqual([]);
  });

  it("treats only-CPS levels or colleges as CPS-only and ignores cannot lists", () => {
    const onlyUc = parseRestrictions(page("Must be enrolled in one of the following Levels:", [uc]));
    const mixed = parseRestrictions(page("Must be enrolled in one of the following Levels:", [uc, "Undergraduate", "Graduate"]));
    const college = parseRestrictions(page("Must be enrolled in one of the following Colleges:", ["College of Professional Studies"]));
    const cannot = parseRestrictions(page("Cannot be enrolled in one of the following Levels:", [uc]));
    expect(sectionIsCpsOnly(onlyUc)).toBe(true);
    expect(sectionIsCpsOnly(mixed)).toBe(false);
    expect(sectionIsCpsOnly(college)).toBe(true);
    expect(sectionIsCpsOnly(cannot)).toBe(false);
    expect(sectionIsCpsOnly([])).toBe(false);
    expect(sectionIsCpsOnly(null)).toBeNull();
    expect(sectionIsCpsOnly(undefined)).toBeNull();
  });

  it("shows the full note only when every section is known and CPS-only", () => {
    const cps = parseRestrictions(page("Must be enrolled in one of the following Levels:", [uc]));
    const open = parseRestrictions(page("Must be enrolled in one of the following Levels:", [uc, "Undergraduate"]));
    expect(courseCpsNote([])).toBeNull();
    expect(courseCpsNote([{ restrictions: null }, { restrictions: undefined }])).toBeNull();
    expect(courseCpsNote([{ restrictions: open }])).toBeNull();
    expect(courseCpsNote([{ restrictions: open }, { restrictions: null }])).toBeNull();
    expect(courseCpsNote([{ restrictions: cps }])).toBe(CPS_ONLY_NOTE);
    expect(courseCpsNote([{ restrictions: cps }, { restrictions: cps }])).toBe(CPS_ONLY_NOTE);
    expect(courseCpsNote([{ restrictions: cps }, { restrictions: null }])).toBe(CPS_SOME_NOTE);
    expect(courseCpsNote([{ restrictions: cps }, { restrictions: cps }, { restrictions: null }])).toBe(CPS_SOME_NOTE);
    expect(courseCpsNote([{ restrictions: cps }, { restrictions: open }])).toBe(CPS_SOME_NOTE);
  });
});

describe("CPS restriction groups", () => {
  const levels = (values: string[]) => page("Must be enrolled in one of the following Levels", values);
  const colleges = (values: string[]) => page("Must be enrolled in one of the following COLLEGES:", values);
  const only = (html: string) => sectionIsCpsOnly(parseRestrictions(html));

  it("checks all nonempty must lists in each category independently", () => {
    expect(only(levels([]) + levels([uc]))).toBe(true);
    expect(only(levels([uc]) + levels(["Graduate"]))).toBe(false);
    expect(only(colleges(["CPS"]) + colleges(["Engineering"]))).toBe(false);
    expect(only(levels(["Graduate"]) + colleges(["CPS"]))).toBe(true);
    expect(only(levels([uc]) + colleges(["Engineering"]))).toBe(true);
    expect(only(levels([]) + colleges([]))).toBe(false);
  });

  it.each(["CPS", "cps-Undergraduate", "CPS - Graduate", "NU College of Professional Studies (CPS)"])(
    "recognizes the college label %s", (name) => expect(only(colleges([name]))).toBe(true),
  );

  it("keeps college abbreviations separate from the exact level prefix", () => {
    expect(only(levels(["CPS", "cps - Graduate"]))).toBe(false);
    expect(only(colleges(["CPSA"]))).toBe(false);
    expect(only(levels([uc]) + page("Cannot be enrolled in one of the following Levels", ["Graduate"]))).toBe(true);
  });
});
