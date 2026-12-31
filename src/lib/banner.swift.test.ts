import { describe, expect, it } from "vitest";
import { meetingFromBanner, parseCatalogDetails, parseCorequisites, parseDescription, parsePrerequisites, subjectLookup } from "./banner";
import { decodeEntities } from "./html";
import { dayCompactLabel, isFinalExam, isReqAnd, isReqOr, keyId, meetingLocation, referencedCourses, reqCourse, reqOr, reqTest, requisiteSatisfied } from "./models";

const subjects = subjectLookup([
  { code: "CS", name: "Computer Science" },
  { code: "DS", name: "Data Science" },
  { code: "MATH", name: "Mathematics" },
  { code: "EECE", name: "Electrical and Comp Engineerng" },
]);

function row(andOr = "", open: boolean | string = false, test = "", score = "", subject = "", number = "", close: boolean | string = false): string {
  const left = typeof open === "string" ? open : open ? "(" : "";
  const right = typeof close === "string" ? close : close ? ")" : "";
  return `<tr><td>${andOr}</td><td>${left}</td><td>${test}</td><td>${score}</td><td>${subject}</td><td>${number}</td><td>Undergraduate</td><td>D-</td><td>${right}</td></tr>`;
}

function table(rows: string[]): string {
  return `<section><table class="basePreqTable"><thead><tr><th>And/Or</th></tr></thead><tbody>${rows.join("")}</tbody></table></section>`;
}

describe("BannerParserTests", () => {
  it("parsesNestedPrerequisites", () => {
    const html = table([
      row("", true),
      row("", true, "", "", "Computer Science", "2100"),
      row("Or", false, "", "", "Computer Science - MMC", "201M"),
      row("Or", false, "", "", "Computer Science", "2510"),
      row("Or", false, "", "", "Data Science", "2500", true),
      row("And", true, "", "", "Computer Science", "1800"),
      row("Or", false, "", "", "Mathematics", "209M"),
      row("Or", false, "", "", "Electrical and Comp Engineerng", "2160", true),
      row("", false, "", "", "", "", true),
      row("Or", false, "", "", "Computer Science", "2700"),
    ]);
    const requisite = parsePrerequisites(html, subjects);
    expect.soft(requisite != null && isReqOr(requisite)).toBe(true);
    if (requisite && isReqOr(requisite)) {
      expect.soft(requisite.or.length).toBe(2);
      expect.soft(requisite.or.at(-1)).toEqual(reqCourse({ subject: "CS", number: "2700" }));
      const first = requisite.or[0];
      expect.soft(first != null && isReqAnd(first)).toBe(true);
      if (first && isReqAnd(first)) expect.soft(first.and.length).toBe(2);
    }
    const keys = referencedCourses(requisite ?? { and: [] }).map(keyId);
    expect.soft(keys).toContain("EECE 2160");
    expect.soft(keys).toContain("CS 201M");
  });

  it("keeps nested alternatives distinct when parentheses share a cell", () => {
    const html = table([
      row("", "((", "", "", "CS", "2100"),
      row("Or", false, "Placement", "75.5", "", "", true),
      row("And", false, "", "", "CS", "1800", true).replace("D-", "B+"),
      row("Or", false, "", "", "DS", "2500"),
    ]);
    const tree = parsePrerequisites(html, subjects)!;
    expect(tree).toEqual({
      or: [
        { and: [{ or: [{ s: "CS", n: "2100" }, { test: "Placement", score: 75.5 }] }, { s: "CS", n: "1800" }] },
        { s: "DS", n: "2500" },
      ],
    });
    expect(requisiteSatisfied(tree, new Set(["CS 2100"]))).toBe(false);
    expect(requisiteSatisfied(tree, new Set(["CS 1800"]))).toBe(false);
    expect(requisiteSatisfied(tree, new Set(["CS 1800"]), true)).toBe(true);
    expect(requisiteSatisfied(tree, new Set(["CS 1800", "CS 2100"]))).toBe(true);
    expect(requisiteSatisfied(tree, new Set(["DS 2500"]))).toBe(true);
  });

  it("evaluates AND before OR inside repeated parentheses unless a subgroup overrides it", () => {
    const a = (open = "((") => row("", open, "", "", "CS", "1000");
    const b = (op: string, open = "", close = "") => row(op, open, "", "", "CS", "2000", close);
    const c = (op: string, close = "))") => row(op, "", "", "", "CS", "3000", close);
    const parse = (...rows: string[]) => parsePrerequisites(table(rows), subjects)!;
    const andOr = parse(a(), b("And"), c("Or"));
    const orAnd = parse(a(), b("Or"), c("And"));
    const rightGroup = parse(a(), b("And", "("), c("Or", ")))"));
    const leftGroup = parse(a("((("), b("Or", "", ")"), c("And"));

    for (let mask = 0; mask < 8; mask++) {
      const taken = new Set(["CS 1000", "CS 2000", "CS 3000"].filter((_, i) => mask & (1 << i)));
      const [x, y, z] = [taken.has("CS 1000"), taken.has("CS 2000"), taken.has("CS 3000")];
      expect(requisiteSatisfied(andOr, taken)).toBe((x && y) || z);
      expect(requisiteSatisfied(orAnd, taken)).toBe(x || (y && z));
      expect(requisiteSatisfied(rightGroup, taken)).toBe(x && (y || z));
      expect(requisiteSatisfied(leftGroup, taken)).toBe((x || y) && z);
    }
  });

  it("distinguishes an empty prerequisite table from a partially readable one", () => {
    const first = row("", false, "", "", "CS", "1800");
    expect(parsePrerequisites(table([]), subjects)).toBeNull();
    for (const malformed of [
      row("", false, "", "", "CS", "2100"),
      row("", false, "Placement", "75"),
      row("", true) + row("", false, "", "", "CS", "2100", true),
      row("And", false, "", "", "CS"),
      row("Or", false, "", "", "", "2100"),
      row("And", false, "", "75"),
      row("Or"),
      "<tr><td>And</td><td></td><td></td><td></td><td>CS</td></tr>",
      row("And", true, "", "", "CS", "2100"),
      row("And", false, "", "", "CS", "2100", true),
      row("And", true, "", "", "", "", true),
      row("And", false, "", "", "CS", "2100").replace("</tr>", ""),
    ]) {
      expect.soft(parsePrerequisites(table([first, malformed]), subjects), malformed).toBeUndefined();
    }
  });

  it("requires all corequisites across both Banner table layouts", () => {
    const tree = parseCorequisites(table([
      "<tr><td>Computer Science</td><td>3001</td><td>Lab</td></tr>",
      "<tr><td></td><td>Mathematics</td><td>1342</td><td>Recitation</td></tr>",
    ]), subjects)!;
    expect(requisiteSatisfied(tree, new Set(["CS 3001"]))).toBe(false);
    expect(requisiteSatisfied(tree, new Set(["CS 3001", "MATH 1342"]))).toBe(true);
  });

  it("distinguishes confirmed empty corequisites from a truncated table", () => {
    expect(parseCorequisites("<p>No corequisite information available.</p>", subjects)).toBeNull();
    expect(parseCorequisites(table([]), subjects)).toBeNull();
    const first = "<tr><td>CS</td><td>3001</td><td>Lab</td></tr>";
    for (const partial of ["<tr><td>DS</td></tr>", first.replace("</tr>", ""), first.replace("</td>", "")]) {
      expect.soft(parseCorequisites(table([first, partial]), subjects)).toBeUndefined();
    }
  });

  it("parsesSingleCourseAndTests", () => {
    const single = table([row("", false, "", "", "Computer Science", "2100")]);
    expect.soft(parsePrerequisites(single, subjects)).toEqual(reqCourse({ subject: "CS", number: "2100" }));
    const withTest = table([row("", false, "", "", "Mathematics", "1341"), row("Or", false, "Graduate Admission")]);
    expect.soft(parsePrerequisites(withTest, subjects)).toEqual(
      reqOr([reqCourse({ subject: "MATH", number: "1341" }), reqTest("Graduate Admission")]),
    );
  });

  it("emptyPrerequisitesAreNil", () => {
    const html = `<section aria-labelledby="preReqs"><h3>Catalog Prerequisites</h3> No prerequisite information available.</section>`;
    expect.soft(parsePrerequisites(html, subjects)).toBeNull();
    expect(parseCorequisites("<h3>Catalog Co-requisites</h3> No corequisites available.", subjects)).toBeNull();
  });

  it("does not interpret error pages ending with an empty requisite message as removals", () => {
    expect.soft(parsePrerequisites("Error: no prerequisites available.", subjects)).toBeUndefined();
    expect.soft(parsePrerequisites("Your session has expired. No prerequisite information available.", subjects)).toBeUndefined();
    expect.soft(parseCorequisites("Request blocked. No corequisites available.", subjects)).toBeUndefined();
  });

  it("parsesCorequisites", () => {
    const html = `<section><table class="basePreqTable"><thead><tr><th>Subject</th></tr></thead><tbody>
        <tr><td>Computer Science</td><td>3001</td><td>Recitation for CS 3000</td></tr>
        </tbody></table></section>`;
    expect.soft(parseCorequisites(html, subjects)).toEqual(reqCourse({ subject: "CS", number: "3001" }));
  });

  it("parsesDescriptionAndCatalogDetails", () => {
    const description = `<section aria-labelledby="courseDescription">
            <!--display course description-->
            Covers the derivative &amp; integration.<br/>
        </section>`;
    expect.soft(parseDescription(description)).toBe("Covers the derivative & integration.");
    const details = `<section aria-labelledby="catalog">
         <span class="status-bold">Title:</span>Algorithms and Data<br/>
         <span class="status-bold">College:</span>
         <span>Khoury Coll of Comp Sciences CS</span><br/>
         <span class="status-bold">Department:</span>
         <span>Computer Science CS</span><br/>
        </section>`;
    const parsed = parseCatalogDetails(details);
    expect.soft(parsed.title).toBe("Algorithms and Data");
    expect.soft(parsed.college).toBe("Khoury College of Computer Sciences");
    expect.soft(parsed.department).toBe("Computer Science");
  });

  it("decodesEntities", () => {
    expect.soft(decodeEntities("Fin Accounting &amp; Reporting")).toBe("Fin Accounting & Reporting");
    expect.soft(decodeEntities("O&#39;Brien &#x2014; &quot;Hi&quot;")).toBe("O'Brien — \"Hi\"");
    expect.soft(decodeEntities("AT&T")).toBe("AT&T");
  });

  it("convertsBannerMeetingTimes", () => {
    const meeting = meetingFromBanner({
      beginTime: "0800",
      endTime: "0905",
      building: "DG",
      buildingDescription: "Dodge Hall",
      room: "070",
      campus: "BOS",
      startDate: "09/09/2026",
      endDate: "12/13/2026",
      meetingType: "CLAS",
      meetingTypeDescription: "Class",
      monday: true,
      tuesday: false,
      wednesday: true,
      thursday: true,
      friday: false,
      saturday: false,
      sunday: false,
    });
    expect.soft(meeting.start).toBe(480);
    expect.soft(meeting.end).toBe(545);
    expect.soft(dayCompactLabel(meeting.days)).toBe("MWR");
    expect.soft(meetingLocation(meeting)).toBe("DG 070");
    expect.soft(meeting.startDate).toBe("2026-09-09");
    expect.soft(isFinalExam(meeting)).toBe(false);
  });
});
