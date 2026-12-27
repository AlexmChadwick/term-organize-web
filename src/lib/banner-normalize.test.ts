import { describe, expect, it } from "vitest";
import { bannerDateISO, meetingFromBanner, mergeCatalog, parseCatalogDetails, sectionsFromBanner, type BannerMeeting } from "./banner";
import { CatalogIndex } from "./catalog-index";
import { normalizeBundledCatalog } from "./catalog-normalize";
import { decodeEntities, plainText } from "./html";
import { Day, meetingIsOnline, termCollege, termName, weeklyMeetings, type Meeting } from "./models";
import { sectionIsCpsOnly } from "./restrictions";

const section = { subject: "ITC", courseNumber: "1000", courseReferenceNumber: "10001" };

describe("Banner character references", () => {
  it("decodes complete named, decimal and hex references through the last Unicode scalar", () => {
    expect(decodeEntities("&AMP; &frac12; &#39; &#X1F4DA; &#1114111;")).toBe("& ½ ' \u{1f4da} \u{10ffff}");
    expect(decodeEntities("&ndash;&mdash;")).toBe("\u2013\u2014");
  });

  it.each(["&#12oops;", "&#x20zz;", "&#xD800;", "&#57343;", "&#1114112;", "&#xFFFFFFFF;", "&#-1;", "&#;", "&unknown;", "&copy"])(
    "leaves %s intact and continues decoding",
    (reference) => {
      expect(decodeEntities(reference + " &amp;")).toBe(reference + " &");
    },
  );

  it("decodes two layers for HTML, section titles and names, one for reference labels", () => {
    const encoded = "A&amp;amp;B &amp;#x27;C&amp;#39;";
    expect(plainText("<!--removed--><p>" + encoded + "</p>&amp;nbsp; Done")).toBe("A&B 'C'\nDone");
    expect(parseCatalogDetails("Title: " + encoded + "\rCredit Hours: 0.000 TO 2.500")).toMatchObject({
      title: "A&B 'C'", minCredits: 0, maxCredits: 2.5,
    });
    const [result] = sectionsFromBanner([{
      ...section, courseTitle: encoded, campusDescription: "A&amp;amp;B",
      meetingsFaculty: [{ faculty: [{ displayName: "  " + encoded + " " }, { displayName: "&amp;nbsp;" }] }],
    }]);
    expect(result).toMatchObject({ title: "A&B 'C'", instructors: [{ name: "A&B 'C'" }], campus: "A&amp;B" });
  });
});

describe("Banner meetings", () => {
  it.each(["", "  ", "09:00", "9e2", "0x10", "9.5", "-100", "1260", "2400", "00000", null, undefined, 900])(
    "treats invalid or absent time %s as unknown without dropping the other endpoint",
    (value) => {
      const time = value as string | null;
      expect(meetingFromBanner({ beginTime: time, endTime: "1000" })).toMatchObject({ start: null, end: 600 });
      expect(meetingFromBanner({ beginTime: "0000", endTime: time })).toMatchObject({ start: 0, end: null });
    },
  );

  it("uses only true weekday flags and keeps valid weekend, midnight and final exam data", () => {
    const meeting = meetingFromBanner({
      sunday: true, monday: "false", tuesday: 1, wednesday: null, thursday: true, friday: false, saturday: true,
      beginTime: "0000", endTime: "2359", meetingType: "FNEX", meetingTypeDescription: "Class",
      building: " DG ", buildingDescription: " A &amp; B ", room: " 070 ", campus: " BOS ",
    } as unknown as BannerMeeting);
    expect(meeting).toMatchObject({
      days: Day.sunday | Day.thursday | Day.saturday, start: 0, end: 1439, kind: "Final Exam",
      buildingCode: "DG", building: "A & B", room: "070", campusCode: "BOS",
    });
    expect(meetingFromBanner({ building: {}, buildingDescription: 7, room: true, campus: [] } as unknown as BannerMeeting))
      .toMatchObject({ buildingCode: null, building: null, room: null, campusCode: null });
  });

  it.each(["02/29/2027", "1/0/2026", "04/31/2027", "13/2/2027", "2/3/2e3", "2027-02-01"])("drops invalid date %s", (date) => {
    expect(bannerDateISO(date)).toBeNull();
    expect(bannerDateISO("2/29/2028")).toBe("2028-02-29");
  });

  it.each(["202734", "202735"])("keeps campus codes distinct from CPS eligibility in %s", (code) => {
    const term = { code, bannerDescription: "Spring 2027 CPS " + (code.endsWith("4") ? "Semester" : "Quarter") };
    const catalog = mergeCatalog({
      term, campuses: [{ code: "CPS", name: "Professional Studies" }],
      fresh: [{ ...section, campusDescription: "Professional Studies", meetingsFaculty: [
        { meetingTime: { campus: " CPS ", room: " rOoM ", building: " ", buildingDescription: "&nbsp;" } },
        { meetingTime: { campus: " VTL " } },
      ] }],
    });
    expect(termCollege(code)).toBe("cps");
    expect(termName(term)).toBe("Spring 2027 · CPS " + (code.endsWith("4") ? "Semester" : "Quarter"));
    const result = catalog.sections[0]!;
    expect(result.campus).toBe("Professional Studies");
    expect(result.meetings[0]).toMatchObject({ campusCode: "CPS", buildingCode: null, building: null, room: null });
    expect(meetingIsOnline(result.meetings[0]!)).toBe(false);
    expect(meetingIsOnline(result.meetings[1]!)).toBe(true);
    expect(sectionIsCpsOnly(result.restrictions)).toBeNull();
  });

  it("keeps invalid live and legacy meetings out of schedules and room bookings", () => {
    const catalog = mergeCatalog({
      term: { code: "202730", bannerDescription: "Spring" },
      fresh: [{ ...section, meetingsFaculty: [{ meetingTime: { monday: true, beginTime: "930", endTime: "0900" } }] }],
    });
    const valid = { start: 540, end: 600, days: Day.monday, kind: "Class", buildingCode: " AB ", room: " 10 " };
    catalog.sections[0]!.meetings.push(
      { ...valid, days: -1 }, { ...valid, days: 128 }, { ...valid, days: "2" } as unknown as Meeting,
      { ...valid, start: 0.5 }, { ...valid, end: 1441 }, { ...valid, end: 540 },
      { ...valid, buildingCode: " " }, { ...valid, room: "room" }, valid,
    );
    const cleaned = normalizeBundledCatalog(catalog);
    expect(normalizeBundledCatalog(cleaned)).toEqual(cleaned);
    expect(valid.buildingCode).toBe(" AB ");
    expect(weeklyMeetings(cleaned.sections[0]!)).toHaveLength(3);
    const buildings = CatalogIndex.build(cleaned).buildings;
    expect(buildings).toHaveLength(1);
    expect(buildings[0]?.rooms.map((room) => [room.label, room.bookings.length])).toEqual([["AB 10", 1]]);
  });
});
