import { describe, expect, it } from "vitest";
import { Day } from "./models";
import { confirmBlock, groundDraft, interpretPreferences } from "./nl";
import { emptyPreferences } from "./preferences";
import { filterReasonBit, preferenceRejectionBits } from "./schedule/preference-rules";
import { course, generate, section } from "./schedule/swift-fixtures";

describe("natural language time bounds", () => {
  it.each(["I can't do", "I cannot take", "I can not have", "I can't"])("keeps the direction of %s without a class noun", (cue) => {
    expect(interpretPreferences(cue + " after 5pm").preferences).toEqual({
      ...emptyPreferences(), latestEnd: { minutes: 1020, strength: "required" },
    });
    expect(interpretPreferences(cue + " before 9am").preferences).toEqual({
      ...emptyPreferences(), earliestStart: { minutes: 540, strength: "required" },
    });
  });

  it.each([
    "no classes before", "nothing before", "not before", "start after", "starting at",
    "no earlier than", "after", "I can’t do classes before", "I cannot do classes before",
    "I can't take classes before", "I can't have classes before",
    "I can't attend before", "I can't do courses before", "I can't take any classes before",
    "I can't take a class before", "no courses before", "no sections before",
  ])("reads %s as only a start", (cue) => {
    const { preferences, draft, summary } = interpretPreferences(cue + " 10 AM");
    expect(preferences.earliestStart).toEqual({ minutes: 600, strength: "required" });
    expect(preferences.latestEnd).toBeFalsy();
    expect(draft.latestEnd).toBeUndefined();
    expect(preferences.timeOfDay).toEqual({});
    expect(summary).toEqual(["No classes before 10:00 AM"]);
  });

  it.each([
    "nothing after", "no classes after", "not after", "no later than", "before",
    "I can't do classes after", "I can’t do classes after", "I cannot do classes after",
    "I can't take classes after", "I can't have classes after",
    "I can't attend after", "I can't do courses after", "I can't take any classes after",
    "no courses after", "no sections after",
    "done by", "out by", "home by", "finish by", "finished by", "end by",
  ])("reads %s as only an end", (cue) => {
    const { preferences, draft, summary } = interpretPreferences(cue + " 5pm");
    expect(preferences.latestEnd).toEqual({ minutes: 1020, strength: "required" });
    expect(preferences.earliestStart).toBeFalsy();
    expect(draft.earliestStart).toBeUndefined();
    expect(preferences.timeOfDay).toEqual({});
    expect(summary).toEqual(["Done by 5:00 PM"]);
  });

  it.each([
    ["no classes before 10, done by 5", 600, 1020],
    ["No classes before 9am or after 5pm", 540, 1020],
    ["No classes starting earlier than 9am, or later than 5pm", 540, 1020],
    ["No classes starting earlier than 9am and starting later than 5pm", 540, 1020],
    ["No classes that start earlier than 9am or start later than 5pm", 540, 1020],
    ["I cannot take classes after 5pm and before 9am", 540, 1020],
    ["nothing after 5 and after 9", 540, 1020],
    ["AFTER 9:15 a.m. but NOTHING AFTER 5:45 P.M.", 555, 1065],
    ["after 930, before 1800", 570, 1080],
    ["after 07:30, no later than 16:00", 450, 960],
    ["start at noon, end by midnight", 720, 1440],
    ["after 12am, before 12pm", 0, 720],
    ["after 1, done by 5:30pm", 780, 1050],
    ["After 7:00, done by 9:3", 420, 543],
    ["after 1:30, done by 5:30", 90, 330],
  ] as const)("handles %s", (description, start, end) => {
    const { preferences } = interpretPreferences(description);
    expect(preferences.earliestStart?.minutes).toBe(start);
    expect(preferences.latestEnd?.minutes).toBe(end);
    expect(preferences.timeOfDay).toEqual({});
  });

  it.each([
    ["I can't attend after 5pm", "latestEnd", 1020],
    ["I can't do courses after 5pm", "latestEnd", 1020],
    ["I can't take any classes after 5pm", "latestEnd", 1020],
    ["No courses before 9am", "earliestStart", 540],
    ["No sections before 9am", "earliestStart", 540],
    ["I can't take online classes after 5pm", "latestEnd", 1020],
    ["I can't take online or hybrid classes after 5pm", "latestEnd", 1020],
    ["I can't attend in person classes after 5pm", "latestEnd", 1020],
    ["I can't take virtual classes after 5pm", "latestEnd", 1020],
    ["No face-to-face sections before 9am", "earliestStart", 540],
    ["I can't attend in-person classes after 5pm", "latestEnd", 1020],
    ["I can't do my classes before 9am", "earliestStart", 540],
    ["I can't make classes before 9am", "earliestStart", 540],
    ["I can't make any hybrid sections before 9am", "earliestStart", 540],
    ["I can't take a remote course after 5pm", "latestEnd", 1020],
    ["No classes earlier than 9am", "earliestStart", 540],
    ["No classes later than 5pm", "latestEnd", 1020],
    ["No classes starting before 9am", "earliestStart", 540],
    ["No classes starting after 5pm", "latestEnd", 1020],
    ["No classes starting earlier than 9am", "earliestStart", 540],
    ["No classes starting later than 5pm", "latestEnd", 1020],
    ["I can't take classes starting earlier than 9am", "earliestStart", 540],
    ["I can't take classes starting later than 5pm", "latestEnd", 1020],
    ["No classes ending later than 5pm", "latestEnd", 1020],
    ["No classes any later than 5pm", "latestEnd", 1020],
    ["I don't want classes later than 5pm", "latestEnd", 1020],
    ["Avoid classes later than 5pm", "latestEnd", 1020],
    ["No classes that start later than 5pm", "latestEnd", 1020],
    ["No classes that start earlier than 9am", "earliestStart", 540],
    ["No classes beginning earlier than 9am", "earliestStart", 540],
    ["No classes starting any earlier than 9am", "earliestStart", 540],
    ["I can't start earlier than 9am", "earliestStart", 540],
    ["I don't want classes earlier than 9am", "earliestStart", 540],
    ["I do not want classes that begin any earlier than 9am", "earliestStart", 540],
    ["Avoid classes that end any later than 5pm", "latestEnd", 1020],
    ["No evening classes after 5pm", "latestEnd", 1020],
    ["No asynchronous classes after 5pm", "latestEnd", 1020],
    ["No fully online classes after 5pm", "latestEnd", 1020],
    ["No early morning classes before 9am", "earliestStart", 540],
    ["Start after 10am", "earliestStart", 600],
    ["Starting before 5pm", "latestEnd", 1020],
    ["Earlier than 5pm", "latestEnd", 1020],
    ["Later than 9am", "earliestStart", 540],
  ] as const)("keeps only the intended bound in %s", (text, field, minutes) => {
    const { preferences, draft } = interpretPreferences(text);
    expect(preferences[field]).toEqual({ minutes, strength: "required" });
    expect(draft.format).toBeUndefined();
    expect(preferences.timeOfDay).toEqual({});
    const other = field === "earliestStart" ? "latestEnd" : "earliestStart";
    expect(preferences[other]).toBeFalsy();
    expect(draft[other]).toBeUndefined();
  });

  it.each([
    "No classes scheduled to run later than 5pm",
    "No classes on Mondays that run later than 5pm",
    "I don't want lectures earlier than 9am",
    "I cannot possibly start before 9am",
  ])("explains an unrecognized negation instead of reversing %s", (text) => {
    const { preferences, summary } = interpretPreferences(text + ", Fridays off");
    expect(preferences).toEqual({ ...emptyPreferences(), daysOff: Day.friday });
    expect(summary.join(" ")).toMatch(/skipped.*limit/i);
  });

  it.each([
    ["I'm not a morning person so start after 10am", "earliestStart", 600, { morning: "avoid", earlyMorning: "avoid" }, 0],
    ["I don't like mornings so start after 10am", "earliestStart", 600, { morning: "avoid", earlyMorning: "avoid" }, 0],
    ["I can't do mornings so start after 10am", "earliestStart", 600, { morning: "avoid", earlyMorning: "avoid" }, 0],
    ["I don't want early classes so start after 10am", "earliestStart", 600, { morning: "avoid", earlyMorning: "avoid" }, 0],
    ["I can't do evenings so done by 5pm", "latestEnd", 1020, { evening: "avoid", night: "avoid" }, 0],
    ["I have no car so I need to be done by 5pm", "latestEnd", 1020, {}, 0],
    ["I need to avoid traffic so start after 10am", "earliestStart", 600, {}, 0],
    ["No Friday classes done by 5pm", "latestEnd", 1020, {}, Day.friday],
    ["I can't drive because I work nights, start after 10am", "earliestStart", 600, { night: "avoid" }, 0],
    ["I have no car since the move and I finish by 5pm", "latestEnd", 1020, {}, 0],
    ["I don't like mornings because I commute, starting after 10am", "earliestStart", 600, { morning: "avoid", earlyMorning: "avoid" }, 0],
    ["No Friday classes, starting after 10am", "earliestStart", 600, {}, Day.friday],
    ["I don't like mornings and start after 10am", "earliestStart", 600, { morning: "avoid", earlyMorning: "avoid" }, 0],
    ["No evening classes done by 5pm", "latestEnd", 1020, { evening: "avoid", night: "avoid" }, 0],
  ] as const)("keeps a clear limit after an unrelated negation in %s", (text, field, minutes, timeOfDay, daysOff) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences[field]).toEqual({ minutes, strength: "required" });
    expect(preferences[field === "earliestStart" ? "latestEnd" : "earliestStart"]).toBeFalsy();
    expect(preferences.timeOfDay).toMatchObject(timeOfDay);
    expect(preferences.daysOff).toBe(daysOff);
    expect(summary.join(" ")).not.toMatch(/skipped/i);
  });

  it.each([
    "I won't take classes later than 5pm",
    "I wouldn't want classes later than 5pm",
    "I shouldn't have classes later than 5pm",
    "I hate classes later than 5pm",
    "I hate lectures that start at 8am",
    "I dislike classes later than 5pm",
    "I'm unable to start earlier than 9am",
    "I won't start earlier than 9am",
    "I refuse to start earlier than 9am",
    "I'm unavailable before 9am",
    "No lectures before 9am or after 5pm",
    "I'm not available before 9am or after 5pm",
    "I don't want to start before 9am or finish after 5pm",
    "I hate lectures before 9am, or after 5pm",
    "I hate lectures before 9am and after 5pm",
    "I don't want to be done by 5pm",
    "No seminars starting after 3pm",
    "No afternoon labs starting after 3pm",
    "No Friday lectures starting after 3pm",
    "I can't take any Monday classes starting after 3pm",
    "I can't take labs starting after 5pm",
    "I don't like classes starting after 5pm",
    "I never want classes starting after 5pm",
    "No classes that start at 8am",
    "I don't want classes that start at 8am",
    "I hate classes that start at 8am",
    "I hate classes starting after 5pm",
    "I dislike classes starting after 5pm",
    "I refuse classes starting after 5pm",
    "I won't take classes starting after 5pm",
    "I'm unable to take classes starting after 5pm",
    "I hate evening classes starting after 5pm",
    "No classes starting at 8am",
    "No discussions which start at 8am",
    "I won't take online classes starting after 5pm",
    "I can't stand classes starting after 5pm",
    "I hate long chemistry recitations starting after 5pm",
    "No labs or seminars starting after 3pm",
    "No labs and seminars starting after 3pm",
    "No labs, seminars, or discussions starting after 3pm",
    "No labs or lectures before 9am",
    "I hate classes that end by 5pm",
    "I can't take classes that are done by 5pm",
    "I hate labs starting after 3pm or classes starting after 5pm",
  ])("skips and reports every limit governed by the negation in %s", (text) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences).toEqual(emptyPreferences());
    expect(summary.join(" ")).toMatch(/skipped an unclear time limit/i);
  });

  it("keeps a band and a day off beside a skipped limit", () => {
    const { preferences, summary } = interpretPreferences("I hate evenings Fridays off later than 5pm");
    expect(preferences).toMatchObject({ daysOff: Day.friday, timeOfDay: { evening: "avoid" } });
    expect(preferences.earliestStart).toBeFalsy();
    expect(summary.join(" ")).toMatch(/skipped an unclear time limit/i);
  });

  it("keeps a positive comparison in a separate clause", () => {
    const { preferences } = interpretPreferences("No online classes, start later than 9am");
    expect(preferences).toEqual({ ...emptyPreferences(), earliestStart: { minutes: 540, strength: "required" } });
  });

  it.each(["25", "13pm", "0am", "24:01", "9:60", "9:345", "1260", "12345", "10abc", "soon"])(
    "rejects invalid clock %s without reading a prefix", (clock) => {
      const { preferences } = interpretPreferences("after " + clock + ", done by " + clock);
      expect(preferences.earliestStart).toBeFalsy();
      expect(preferences.latestEnd).toBeFalsy();
    },
  );

  it.each([
    "No classes before 9:345",
    "No classes earlier than 9:345",
    "No classes later than 9:345",
    "No classes starting before 9:345",
    "No classes starting after 9:345",
  ])("reports the rejected global clock in %s", (text) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(0);
    expect(preferences.blockedTimes).toEqual([]);
    expect(summary).toEqual(["Skipped invalid time 9:345."]);
  });

  it.each([
    ["starting earlier than 9:345 or later than 5pm", "latestEnd", 1020],
    ["starting later than 9:345 or earlier than 9am", "earliestStart", 540],
  ] as const)("keeps the valid limit in no classes %s", (limits, field, minutes) => {
    const { preferences, summary } = interpretPreferences("No classes " + limits);
    expect(preferences).toEqual({ ...emptyPreferences(), [field]: { minutes, strength: "required" } });
    expect(summary).toContain("Skipped invalid time 9:345.");
  });

  it.each([
    ["Ideally nothing before 10 in the morning", 600],
    ["Ideally after 7 in the morning", 420],
    ["Ideally after 2:30 in the afternoon", 870],
    ["Ideally after 6 in the evening", 1080],
    ["Ideally after 8 at night", 1200],
  ] as const)("uses the clock qualifier without changing saved bands in %s", (text, minutes) => {
    const base = emptyPreferences();
    base.timeOfDay = { morning: "avoid" };
    const { preferences, draft } = interpretPreferences(text, base);
    expect(preferences.earliestStart).toEqual({ minutes, strength: "preferred" });
    expect(preferences.timeOfDay).toEqual({ morning: "avoid" });
    expect(draft.preferredTimes).toEqual([]);
    expect(draft.avoidedTimes).toEqual([]);
  });

  it.each(["after midnight", "after 24:00", "done by 12am", "thereafter 5pm"])("ignores %s", (text) => {
    expect(interpretPreferences(text).preferences).toEqual(emptyPreferences());
  });

  it.each(["after 10, done by 10", "after 10, done by 9"])("drops inconsistent ends in %s", (text) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.latestEnd).toBeFalsy();
    expect(summary).toEqual(["No classes before 10:00 AM", "Time limits conflict. Skipped the end time."]);
  });

  it.each([
    ["done by 5pm", "after 6pm"],
    ["after 10am", "done by 10am"],
    ["after 9, done by 5", "after 5pm"],
    ["ideally after 9, ideally done by 5", "after 6pm, done by 4pm"],
  ])("keeps the saved limits in %s when asked for %s", (saved, request) => {
    const base = interpretPreferences(saved).preferences;
    const { preferences, summary } = interpretPreferences(request, base);
    expect(preferences).toEqual(base);
    expect(summary).toEqual(["Time limits conflict. Kept the saved times."]);
  });

  it("applies independent wishes even when a new start conflicts with a saved end", () => {
    const base = interpretPreferences("done by 5pm").preferences;
    const { preferences, summary } = interpretPreferences("after 6pm, Fridays off", base);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toEqual({ minutes: 1020, strength: "required" });
    expect(preferences.daysOff).toBe(Day.friday);
    expect(summary.join(" ")).toMatch(/conflict.*Days off/);
  });

  it("accepts a replacement pair entirely outside the saved window", () => {
    const base = interpretPreferences("after 9, done by 5").preferences;
    const { preferences, summary } = interpretPreferences("after 6pm, done by 8pm", base);
    expect(preferences.earliestStart?.minutes).toBe(1080);
    expect(preferences.latestEnd?.minutes).toBe(1200);
    expect(summary).toEqual(["No classes before 6:00 PM", "Done by 8:00 PM"]);
  });

  it.each([
    "Ideally after 10am, no classes on Fridays",
    "No classes on Fridays, ideally after 10am",
    "Ideally after 10am and nothing on Fridays",
    "Ideally after 10a.m. No classes on Fridays",
  ])("keeps the start flexible and Friday required in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.earliestStart).toEqual({ minutes: 600, strength: "preferred" });
    expect(preferences.daysOff).toBe(Day.friday);
    expect(preferences.daysOffStrength).toBe("required");
    expect(preferenceRejectionBits(section("1", "CS", "3000", [1], 8, 9), preferences)).toBe(0);
    expect(preferenceRejectionBits(section("2", "CS", "3000", [5], 8, 9), preferences)).toBe(filterReasonBit("prefDayOff"));
  });

  it.each([
    ["Ideally nothing before 10", "preferred"],
    ["I’d like to start after 10", "preferred"],
    ["If it's possible, after 10", "required"],
    ["I need to start after 10 if possible", "required"],
    ["prefer after 10 and ideally done by 5", "preferred"],
    ["Ideally no classes before 9am and after 5pm", "preferred"],
    ["prefer after 10 but nothing after 5", "required"],
    ["Ideally after 10, done by 25:00", "preferred"],
    ["Ideally after 10, after 9", "preferred"],
    ["after 10\nI'd like Fridays off", "required"],
  ] as const)("grounds strength clause by clause for %s", (description, strength) => {
    const { preferences } = interpretPreferences(description);
    expect(preferences.earliestStart?.strength).toBe(strength);
    if (preferences.latestEnd) expect(preferences.latestEnd.strength).toBe(strength);
  });

  it.each([
    "Ideally after 10am, done by 12am",
    "Ideally after 10am, done by 9am",
  ])("ignores a dropped end clock when grounding strength in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.earliestStart).toEqual({ minutes: 600, strength: "preferred" });
    expect(preferences.latestEnd).toBeFalsy();
  });

  it("normalizes curly apostrophes when grounding a draft directly", () => {
    const grounded = groundDraft({ earliestStart: "8am" }, "Ideally after 8am, I can’t do classes before 9");
    expect(grounded.timeLimitsAreFlexible).toBe(true);
  });
});

describe("days off", () => {
  it.each([
    ["I need weekends off", "required"],
    ["No classes on weekends", "required"],
    ["I need the weekend free", "required"],
    ["weekends off", "preferred"],
  ] as const)("applies the requested strength to both weekend days in %s", (text, strength) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.daysOff).toBe(Day.sunday | Day.saturday);
    expect(preferences.daysOffStrength).toBe(strength);
    for (const day of [0, 6]) {
      const reason = preferenceRejectionBits(section("1", "CS", "3000", [day], 10, 11), preferences);
      expect(reason).toBe(strength === "required" ? filterReasonBit("prefDayOff") : 0);
    }
  });

  it("uses an explicit weekday range once without changing saved days or bands", () => {
    const base = interpretPreferences("Mondays off, prefer afternoons").preferences;
    const { preferences, draft, summary } = interpretPreferences("No classes on Fridays from 3pm to 5pm", base);
    expect(preferences).toEqual({
      ...base,
      blockedTimes: [expect.objectContaining({ label: "No classes", days: Day.friday, start: 900, end: 1020, strength: "required", isEnabled: true })],
    });
    expect(draft.daysOff).toEqual([]);
    expect(summary).toEqual(["1 blocked time"]);
  });

  it("blocks only the requested hours for Monday online classes", () => {
    const { preferences, draft } = interpretPreferences("No Monday online classes from 9am to 11am");
    expect(preferences).toEqual({
      ...emptyPreferences(),
      blockedTimes: [expect.objectContaining({ label: "No classes", days: Day.monday, start: 540, end: 660, strength: "required", isEnabled: true })],
    });
    expect(draft.format).toBeUndefined();
  });

  it.each([
    "No online Mondays before 9am",
    "No online or in person Monday classes before 9am",
    "No fully online Monday classes that start any earlier than 9am",
  ])("applies the limit only on Monday in %s", (text) => {
    const { preferences, draft } = interpretPreferences(text);
    expect(preferences).toEqual({
      ...emptyPreferences(),
      blockedTimes: [expect.objectContaining({ label: "No classes", days: Day.monday, start: 0, end: 540, strength: "required", isEnabled: true })],
    });
    expect(draft.format).toBeUndefined();
  });

  it.each([
    "No classes on Fridays before 9am or after 3pm",
    "No classes before 9am or after 3pm on Fridays",
    "I can't have classes on Fridays before 9am, or after 3pm",
    "I can't have classes before 9am, or after 3pm on Fridays",
  ])("keeps both restrictions local in %s", (text) => {
    const base = interpretPreferences("after 8am, done by 6pm").preferences;
    const { preferences, summary } = interpretPreferences(text, base);
    expect(preferences).toEqual({
      ...base,
      blockedTimes: [
        expect.objectContaining({ days: Day.friday, start: 0, end: 540, strength: "required", isEnabled: true }),
        expect.objectContaining({ days: Day.friday, start: 900, end: 1440, strength: "required", isEnabled: true }),
      ],
    });
    expect(summary).toEqual(["2 blocked times"]);
  });

  it.each([
    "No classes on Fridays after 3pm and before 9am on Mondays",
    "No classes after 3pm on Fridays and before 9am on Mondays",
    "No classes on Fridays after 3pm or on Mondays before 9am",
    "I can't do after 3pm on Fridays and Mondays before 9am",
  ])("attaches each clock to its own days in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences).toEqual({
      ...emptyPreferences(),
      blockedTimes: [
        expect.objectContaining({ days: Day.friday, start: 900, end: 1440 }),
        expect.objectContaining({ days: Day.monday, start: 0, end: 540 }),
      ],
    });
    const blocked = filterReasonBit("blockedTime");
    for (const [day, hour, reason] of [[5, 8, 0], [5, 15, blocked], [1, 8, blocked], [1, 15, 0]]) {
      expect(preferenceRejectionBits(section("1", "CS", "3000", [day], hour, hour + 1), preferences)).toBe(reason);
    }
  });

  it("keeps two explicit weekday lists separate", () => {
    const { preferences } = interpretPreferences("No classes on Mon and Wed before 9am or after 3pm on Tue and Thu");
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.monday | Day.wednesday, start: 0, end: 540 },
      { days: Day.tuesday | Day.thursday, start: 900, end: 1440 },
    ]);
  });

  it.each([
    "No classes before 9am, and on Fridays after 3pm",
    "No classes before 9am, and Fridays after 3pm",
    "No classes before 9am, and after 3pm on Fridays",
    "No classes on Fridays after 3pm, and before 9am",
    "No classes before 9am, after 3pm on Fridays",
    "No classes on Fridays after 3pm, before 9am",
  ])("keeps weekday and global limits separate across a comma in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.earliestStart).toEqual({ minutes: 540, strength: "required" });
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(0);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 900, end: 1440 }]);
  });

  it.each([
    "No classes after 3pm on Fridays and Monday classes before 9am",
    "No classes after 3pm on Fridays and Monday sections before 9am",
    "No classes after 3pm on Fridays and Monday courses before 9am",
    "No classes after 3pm on Fridays and Monday online classes before 9am",
    "No classes on Fridays after 3pm, Monday online classes before 9am",
  ])("stops trailing days at a following weekday request in %s", (text) => {
    const { preferences, draft } = interpretPreferences(text);
    expect(draft.format).toBeUndefined();
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(0);
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 900, end: 1440 },
      { days: Day.monday, start: 0, end: 540 },
    ]);
  });

  it.each([
    ["No classes on Fridays after 3pm, Mondays before 9am, Wednesdays after 1pm", Day.wednesday, 780],
    ["No classes on Fridays after 3pm, Mondays before 9am, and Tuesdays after 2pm", Day.tuesday, 840],
    ["No classes after 3pm on Fridays, Monday classes before 9am, Tuesday classes after 5pm", Day.tuesday, 1020],
    ["No classes after 3pm on Fridays and Monday courses before 9am and Tuesday sections after 5pm", Day.tuesday, 1020],
  ] as const)("keeps all three limits on their own weekdays in %s", (text, thirdDay, thirdStart) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences).toEqual({
      ...emptyPreferences(),
      blockedTimes: [
        expect.objectContaining({ days: Day.friday, start: 900, end: 1440, strength: "required" }),
        expect.objectContaining({ days: Day.monday, start: 0, end: 540, strength: "required" }),
        expect.objectContaining({ days: thirdDay, start: thirdStart, end: 1440, strength: "required" }),
      ],
    });
    expect(summary).toEqual(["3 blocked times"]);
  });

  it("keeps only the first limit global before two weekday limits", () => {
    const { preferences } = interpretPreferences("No classes before 9am, on Fridays after 3pm and Mondays before 10am");
    expect(preferences.earliestStart).toEqual({ minutes: 540, strength: "required" });
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(0);
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 900, end: 1440 },
      { days: Day.monday, start: 0, end: 600 },
    ]);
  });

  it("keeps a final starting later than limit on its own weekday", () => {
    const text = "No classes earlier than 9am on Fridays, Mondays before 10am, Wednesdays starting later than 2pm";
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 0, end: 540 },
      { days: Day.monday, start: 0, end: 600 },
      { days: Day.wednesday, start: 840, end: 1440 },
    ]);
    expect(summary).toEqual(["3 blocked times"]);
  });

  it("keeps weekday limits on both sides of a day off", () => {
    const { preferences } = interpretPreferences("No classes on Fridays after 3pm, Mondays off, Wednesdays before 9am");
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(Day.monday);
    expect(preferences.daysOffStrength).toBe("preferred");
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 900, end: 1440 },
      { days: Day.wednesday, start: 0, end: 540 },
    ]);
  });

  it.each([
    ["and before 9am", "earliestStart", 540],
    ["before 9am", "earliestStart", 540],
    ["and after 5pm", "latestEnd", 1020],
    ["or before 9am", "earliestStart", 540],
  ] as const)("keeps the negation across Mondays off, %s", (limit, field, minutes) => {
    const { preferences } = interpretPreferences("No classes on Fridays after 3pm, Mondays off, " + limit);
    expect(preferences).toEqual({
      ...emptyPreferences(),
      daysOff: Day.monday,
      daysOffStrength: "preferred",
      blockedTimes: [expect.objectContaining({ days: Day.friday, start: 900, end: 1440, strength: "required" })],
      [field]: { minutes, strength: "required" },
    });
  });

  it.each(["starting after 10am", "starting later than 10am", "start after 10am"])(
    "starts a new request after a day off with %s", (start) => {
      const { preferences } = interpretPreferences("No classes on Fridays after 3pm, Mondays off, " + start);
      expect(preferences).toEqual({
        ...emptyPreferences(),
        earliestStart: { minutes: 600, strength: "required" },
        daysOff: Day.monday,
        blockedTimes: [expect.objectContaining({ days: Day.friday, start: 900, end: 1440, strength: "required" })],
      });
    },
  );

  it.each([
    "No classes on Fridays after 3pm, start after 10am",
    "No classes on Fridays after 3pm, starting after 10am",
    "No classes on Fridays after 3pm, starting later than 10am",
    "No classes on Fridays after 3pm and start after 10am",
  ])("keeps a new start after a Friday restriction in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences).toEqual({
      ...emptyPreferences(),
      earliestStart: { minutes: 600, strength: "required" },
      blockedTimes: [expect.objectContaining({ days: Day.friday, start: 900, end: 1440 })],
    });
  });

  it("reports a second start without turning it into an end after a day off", () => {
    const { preferences, summary } = interpretPreferences("No classes before 9am, Fridays off, starting after 10am");
    expect(preferences).toEqual({ ...emptyPreferences(), earliestStart: { minutes: 540, strength: "required" }, daysOff: Day.friday });
    expect(summary.join(" ")).toMatch(/skipped.*10am/i);
  });

  it("keeps a positive end after an earlier start and a day off", () => {
    const { preferences } = interpretPreferences("Nothing before 9am, Fridays off, before 5pm");
    expect(preferences).toEqual({
      ...emptyPreferences(),
      earliestStart: { minutes: 540, strength: "required" },
      latestEnd: { minutes: 1020, strength: "required" },
      daysOff: Day.friday,
    });
  });

  it.each([
    ["No classes on Fridays before 10am, end before 5pm", 0, 600, 0],
    ["No classes on Fridays after 3pm, end before 5pm", 900, 1440, 0],
    ["No Friday classes before 10am, end before 5pm", 0, 600, 0],
    ["No classes on Fridays before 10am, Mondays off, ending before 5pm", 0, 600, Day.monday],
    ["No classes on Fridays before 10am and end before 5pm", 0, 600, 0],
    ["No classes on Fridays before 10am, ending earlier than 5pm", 0, 600, 0],
  ] as const)("keeps a positive end after a weekday exclusion in %s", (text, start, end, daysOff) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toEqual({ minutes: 1020, strength: "required" });
    expect(preferences.daysOff).toBe(daysOff);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start, end }]);
    expect(preferences.blockedTimes).toHaveLength(1);
  });

  it.each(["or", "nor"])("keeps the negation across a day off with an explicit %s", (word) => {
    const { preferences } = interpretPreferences(`No classes on Fridays before 10am, Mondays off, ${word} before 9am`);
    expect(preferences.earliestStart).toEqual({ minutes: 540, strength: "required" });
    expect(preferences.latestEnd).toBeFalsy();
  });

  it.each([
    ["No classes on Fridays before 10am, Mondays off, before 5pm", Day.monday],
    ["No classes on Fridays before 10am, Mondays off, and before 5pm", Day.monday],
    ["No classes on Fridays before 10am, Mondays off and before 5pm", Day.monday],
    ["No classes on Fridays before 10am, and before 5pm", 0],
  ] as const)("reports a repeated before limit instead of guessing its direction in %s", (text, daysOff) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(daysOff);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 0, end: 600 }]);
    expect(summary.join(" ")).toMatch(/skipped an unclear time limit at 5pm/i);
  });

  it("reports a repeated after limit instead of reversing it", () => {
    const { preferences, summary } = interpretPreferences("No classes on Fridays after 3pm, Mondays off, after 5pm");
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 900, end: 1440 }]);
    expect(summary.join(" ")).toMatch(/skipped an unclear time limit at 5pm/i);
  });

  it("keeps both global limits around a list of weekday exclusions", () => {
    const { preferences } = interpretPreferences("No classes before 9am, Fridays after 3pm, Monday sections before 10am, and after 6pm");
    expect(preferences.earliestStart).toEqual({ minutes: 540, strength: "required" });
    expect(preferences.latestEnd).toEqual({ minutes: 1080, strength: "required" });
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 900, end: 1440 },
      { days: Day.monday, start: 0, end: 600 },
    ]);
  });

  it("reports a malformed middle limit and keeps later weekdays local", () => {
    const { preferences, summary } = interpretPreferences("No classes on Fridays after 3pm, Mondays before 9:345, Wednesdays after 1pm or before 9am");
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(0);
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 900, end: 1440 },
      { days: Day.wednesday, start: 780, end: 1440 },
      { days: Day.wednesday, start: 0, end: 540 },
    ]);
    expect(summary).toEqual(["Skipped Mon restriction (invalid time 9:345).", "3 blocked times"]);
  });

  it("reads a comma-separated weekday limit as its own block", () => {
    const { preferences } = interpretPreferences("No classes on Fridays after 3pm, Mondays before 9am");
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(preferences.daysOff).toBe(0);
    expect(preferences.blockedTimes).toMatchObject([
      { days: Day.friday, start: 900, end: 1440 },
      { days: Day.monday, start: 0, end: 540 },
    ]);
  });

  it.each([
    ["No classes on Fridays earlier than 9am", 0, 540],
    ["No classes on Fridays starting earlier than 9am", 0, 540],
    ["No classes on Fridays starting later than 3pm", 900, 1440],
    ["No classes starting earlier than 9am on Fridays", 0, 540],
    ["No classes starting later than 3pm on Fridays", 900, 1440],
    ["No classes on Fridays starting before 9am", 0, 540],
    ["No classes on Fridays later than 3pm", 900, 1440],
    ["No classes on Fridays starting after 3pm", 900, 1440],
  ] as const)("reads %s as a partial day", (text, start, end) => {
    const { preferences, draft, summary } = interpretPreferences(text);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start, end }]);
    expect(preferences.daysOff).toBe(0);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(draft.daysOff).toEqual([]);
    expect(summary).toEqual(["1 blocked time"]);
  });

  it("reports an invalid earlier-than clock without saving the day off", () => {
    const base = interpretPreferences("Mondays off").preferences;
    const { preferences, summary } = interpretPreferences("No classes on Fridays earlier than 9:345", base);
    expect(preferences).toEqual(base);
    expect(summary.join(" ")).toContain("9:345");
  });

  it.each(["earlier", "later"])("reports a bad weekday clock after starting %s than", (direction) => {
    const { preferences, summary } = interpretPreferences(`No classes on Fridays starting ${direction} than 9:345`);
    expect(preferences).toEqual(emptyPreferences());
    expect(summary).toEqual(["Skipped Fri restriction (invalid time 9:345)."]);
  });

  it.each([
    "on Fridays after 9:345", "on Fridays before 9:", "before 9:345 on Fridays",
    "on Fridays after 25:00", "on Fri and Sat before 10abc", "on Fridays after", "on Fridays before",
  ])("rejects a malformed weekday limit %s without changing saved days", (limit) => {
    const base = interpretPreferences("Mondays off, prefer mornings").preferences;
    const { preferences, draft, summary } = interpretPreferences("No classes " + limit + ", 2 classes per day", base);
    expect(preferences).toEqual({ ...base, maxClassesPerDay: 2 });
    expect(draft.daysOff).toEqual([]);
    expect(summary).toContain("Up to 2 classes a day");
    expect(summary.join(" ")).toMatch(/Skipped.*(?:clock|time)/);
    expect(summary.join(" ")).toContain(limit.match(/[\d:]+[a-z]*/)?.[0] ?? "missing");
  });

  it("keeps the valid half of a weekday restriction when the other clock is invalid", () => {
    const { preferences, summary } = interpretPreferences("No classes on Fridays after 9:345 or before 9am");
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 0, end: 540 }]);
    expect(preferences.daysOff).toBe(0);
    expect(preferences.latestEnd).toBeFalsy();
    expect(summary.join(" ")).toContain("9:345");
  });

  it.each([
    "No classes after 3pm on Fridays, Mondays off",
    "No classes after 3pm on Fridays and Mondays free",
    "No classes on Fridays after 3pm, Mondays off",
  ])("stops at an independent day off in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.daysOff).toBe(Day.monday);
    expect(preferences.daysOffStrength).toBe("preferred");
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 900, end: 1440 }]);
  });

  it.each(["I need Mondays and Fridays off", "I need Mondays, and Fridays free"])("requires all days in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.daysOff).toBe(Day.monday | Day.friday);
    expect(preferences.daysOffStrength).toBe("required");
    for (const day of [1, 5]) {
      expect(preferenceRejectionBits(section("1", "CS", "3000", [day], 16, 17), preferences)).toBe(filterReasonBit("prefDayOff"));
    }
  });

  it("leaves a coordinated day-off request after a partial day intact", () => {
    const { preferences } = interpretPreferences("No classes after 3pm on Fridays, Mondays and Wednesdays off");
    expect(preferences.daysOff).toBe(Day.monday | Day.wednesday);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 900, end: 1440 }]);
  });

  it.each([
    ["No classes on Fridays after 3pm", Day.friday, 900, 1440],
    ["No classes after 3pm on Fridays", Day.friday, 900, 1440],
    ["No classes on Mon or Wed after 3pm", Day.monday | Day.wednesday, 900, 1440],
    ["No classes on Mon nor Wed after 3pm", Day.monday | Day.wednesday, 900, 1440],
    ["No Friday classes before 10", Day.friday, 0, 600],
    ["Nothing on Tue and Thu before 7 in the morning", Day.tuesday | Day.thursday, 0, 420],
    ["I can't do classes before 9:30 on Mon, Wed, and Fri", Day.monday | Day.wednesday | Day.friday, 0, 570],
  ] as const)("limits only the named days and hours in %s", (description, days, start, end) => {
    const { preferences, draft, summary } = interpretPreferences(description);
    expect(preferences.blockedTimes).toMatchObject([{ days, start, end, strength: "required", isEnabled: true }]);
    expect(preferences.daysOff).toBe(0);
    expect(preferences.earliestStart).toBeFalsy();
    expect(preferences.latestEnd).toBeFalsy();
    expect(draft.daysOff).toEqual([]);
    expect(summary).toEqual(["1 blocked time"]);
  });

  it("keeps partial days separate from saved limits and independent soft wishes", () => {
    const base = interpretPreferences("done by 6pm").preferences;
    const text = "Ideally after 9, no classes on Fridays after 3pm, Mondays off";
    const { preferences } = interpretPreferences(text, base);
    expect(preferences.daysOff).toBe(Day.monday);
    expect(preferences.daysOffStrength).toBe("preferred");
    expect(preferences.earliestStart).toEqual({ minutes: 540, strength: "preferred" });
    expect(preferences.latestEnd).toEqual(base.latestEnd);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.friday, start: 900, end: 1440 }]);
  });

  it.each([
    ["Sunday", Day.sunday], ["Mondays", Day.monday], ["Tues", Day.tuesday],
    ["WED", Day.wednesday], ["Thursdays", Day.thursday], ["Fri", Day.friday], ["Sat", Day.saturday],
  ] as const)("recognizes %s in either position", (day, mask) => {
    for (const text of [day + " off", "free " + day, "skip " + day, "no " + day + " classes"]) {
      expect(interpretPreferences(text).preferences.daysOff, text).toBe(mask);
    }
  });

  it.each([
    ["Mondays and Fridays off", Day.monday | Day.friday, "preferred"],
    ["I need Fridays off", Day.friday, "required"],
    ["No classes on Mon or Wed", Day.monday | Day.wednesday, "required"],
    ["No classes on Mon nor Wed", Day.monday | Day.wednesday, "required"],
    ["no classes on Mon, Wed, and Fri", Day.monday | Day.wednesday | Day.friday, "required"],
    ["nothing on Tue & Thu", Day.tuesday | Day.thursday, "required"],
    ["I work Fridays so I need them off", Day.friday, "required"],
    ["I must have Thursdays free", Day.thursday, "required"],
    ["I’d like Mondays off but I need Friday off", Day.monday | Day.friday, "required"],
    ["no weekends", Day.sunday | Day.saturday, "preferred"],
    ["Sundays off, weekends off", Day.sunday | Day.saturday, "preferred"],
    ["Tues/Thurs free", Day.tuesday | Day.thursday, "preferred"],
    ["I need lunch, ideally Fridays off", Day.friday, "preferred"],
  ] as const)("collects all days and grounds strength for %s", (text, mask, strength) => {
    const { preferences, draft } = interpretPreferences(text);
    expect(preferences.daysOff).toBe(mask);
    expect(preferences.daysOffStrength).toBe(strength);
    expect(new Set(draft.daysOff).size).toBe(draft.daysOff.length);
  });

  it.each(["money off", "friends off", "free samples", "Saturday office hours", "Tuesday",
    "no classes before 10 on Fridays", "no classes after 5 on Mondays", "choir on Fridays 6-8pm"])(
    "does not block a whole day for %s", (text) => {
      expect(interpretPreferences(text).preferences.daysOff).toBe(0);
    },
  );
});

describe("class format", () => {
  it.each([
    ["Monday online classes from 9am to 11am", "online", "Online"],
    ["I want Monday online classes from 9am to 11am", "online", "Online"],
    ["Tuesday hybrid classes from 9am to 11am", "hybrid", "Hybrid"],
    ["I'd love Monday online classes 9-11am", "online", "Online"],
    ["I need Monday online classes 9-11am", "online", "Online"],
    ["I need Monday in person classes 9-11am", "inPerson", "In person"],
  ] as const)("keeps the requested format without blocking %s", (text, format, title) => {
    const { preferences, draft, summary } = interpretPreferences(text);
    expect(preferences).toEqual({ ...emptyPreferences(), format });
    expect(draft.format).toBe(format);
    expect(draft.blockedTimes).toEqual([]);
    expect(summary).toContain(title);
  });

  it("keeps the saved format when excluding Monday online classes", () => {
    const base = emptyPreferences();
    base.format = "hybrid";
    const { preferences, draft, summary } = interpretPreferences("No Monday online classes", base);
    expect(draft.format).toBeUndefined();
    expect(preferences).toEqual({ ...base, daysOff: Day.monday });
    expect(summary).toEqual(["Days off noted"]);
  });

  it.each(["No asynchronous online classes", "No fully asynchronous online classes"])(
    "leaves the format unset for %s", (text) => {
      const { preferences, draft } = interpretPreferences(text);
      expect(draft.format).toBeUndefined();
      expect(preferences.format).toBe("noPreference");
    },
  );

  it("keeps an independent format wish after a weekday exclusion", () => {
    const { preferences } = interpretPreferences("No Monday online classes, I prefer hybrid");
    expect(preferences.format).toBe("hybrid");
  });

  it.each(["No Monday and Wednesday online classes", "No Monday, Wednesday or Friday hybrid classes"])(
    "keeps the format negated across the weekday list in %s", (text) => {
      const { preferences, draft } = interpretPreferences(text);
      expect(draft.format).toBeUndefined();
      expect(preferences.format).toBe("noPreference");
    },
  );

  it.each([
    ["online", "online"], ["remote", "online"], ["virtual", "online"], ["Zoom", "online"],
    ["hybrid", "hybrid"], ["in person", "inPerson"], ["in-person", "inPerson"],
    ["on campus", "inPerson"], ["on-campus", "inPerson"], ["face to face", "inPerson"],
    ["face-to-face", "inPerson"], ["remote or online", "online"],
    ["online, not hybrid", "online"], ["in person but no online", "inPerson"],
    ["avoid in-person, prefer remote", "online"],
    ["avoid online or hybrid but prefer in person", "inPerson"],
    ["no hybrid and I prefer remote", "online"],
    ["I won't drive so I want online", "online"],
  ] as const)("reads %s", (phrase, format) => {
    const { draft, preferences } = interpretPreferences(phrase + " classes");
    expect(draft.format).toBe(format);
    expect(preferences.format).toBe(format);
    expect(preferences.formatStrength).toBe("preferred");
  });

  it.each(["No online or hybrid classes", "avoid virtual and hybrid", "neither remote nor hybrid",
    "No online courses, or hybrid courses", "No online course or hybrid course",
    "No online classes, or hybrid classes", "No online sections, or hybrid sections", "I can't take online or hybrid classes",
    "without online, hybrid, or in-person classes", "I don't want online classes or hybrid sections",
    "no online classes", "avoid hybrid", "I don't want in person", "virtualization",
    "I won't take online classes", "I refuse to take hybrid classes", "I don't like online classes", "I'd rather not have online classes",
    "zooming", "remotely", "fewer days on campus", "online or in person", ""])(
    "keeps the existing format for %s", (text) => {
      const base = emptyPreferences();
      base.format = "inPerson";
      base.formatStrength = "required";
      const { preferences, draft } = interpretPreferences(text, base);
      expect(draft.format).toBeUndefined();
      expect(preferences.format).toBe("inPerson");
      expect(preferences.formatStrength).toBe("required");
    },
  );
});

describe("combined schedule requests", () => {
  it("keeps a connected limit separate from the following commitment name", () => {
    const { preferences } = interpretPreferences("No classes before 9am or after 5pm and Choir Tue 6-8pm");
    expect(preferences.earliestStart).toEqual({ minutes: 540, strength: "required" });
    expect(preferences.latestEnd).toEqual({ minutes: 1020, strength: "required" });
    expect(preferences.blockedTimes).toMatchObject([{ label: "Choir", days: Day.tuesday, start: 1080, end: 1200 }]);
  });

  it("reads the Swift assistant example and preserves unrelated wishes on reapplication", () => {
    const text = "No classes before 10, choir Tuesdays 6-8pm, Fridays off";
    const base = emptyPreferences();
    base.campus = "Boston";
    const { preferences } = interpretPreferences(text, base);
    expect(preferences.earliestStart).toEqual({ minutes: 600, strength: "required" });
    expect(preferences.timeOfDay).toEqual({});
    expect(preferences.daysOff).toBe(Day.friday);
    expect(preferences.daysOffStrength).toBe("preferred");
    expect(preferences.blockedTimes).toMatchObject([
      { label: "choir", days: Day.tuesday, start: 1080, end: 1200, strength: "required" },
    ]);
    expect(preferences.campus).toBe("Boston");
    expect(base.blockedTimes).toEqual([]);
    expect(interpretPreferences(text, preferences).preferences).toEqual(preferences);
  });

  it("keeps a recurring commitment separate from days off and time bands", () => {
    const text = "I have robotics club Tuesdays and Thursdays 6\u20138pm, I’d like Fridays off and a lunch break";
    const { preferences } = interpretPreferences(text);
    expect(preferences.blockedTimes).toMatchObject([
      { label: "robotics club", days: Day.tuesday | Day.thursday, start: 1080, end: 1200 },
    ]);
    expect(preferences.daysOff).toBe(Day.friday);
    expect(preferences.lunch?.minutes).toBe(30);
    expect(preferences.timeOfDay).toEqual({});
  });
});

describe("blocked time feedback", () => {
  const restriction = "No classes on Fridays after 3pm";
  const fridayLecture = section("1", "CS", "3000", [5], 16, 17);

  it.each([
    "I'm available Tuesdays from 6pm to 8pm",
    "I can take classes Tuesdays from 6pm to 8pm",
    "I am only available on Tuesdays and Thursdays 6-8pm",
    "I can only attend classes on Tuesdays 6-8pm",
    "I'm free Tuesdays from 6 to 8 in the evening",
  ])("leaves positive availability unblocked in %s", (text) => {
    const base = interpretPreferences("Mondays off, prefer mornings, " + restriction).preferences;
    const { preferences, draft, offers, summary } = interpretPreferences(text, base);
    expect(preferences).toEqual(base);
    expect(draft.blockedTimes).toEqual([]);
    expect(offers).toEqual([]);
    expect(summary.join(" ")).toMatch(/cannot.*availability/i);
    expect(preferenceRejectionBits(section("1", "CS", "3000", [2], 18, 20), preferences)).toBe(0);
  });

  it.each([
    "My availability is Tuesdays from 6pm to 8pm",
    "I have availability on Tuesdays from 6pm to 8pm",
    "I can take in-person classes on Tuesdays from 6pm to 8pm",
    "I'm available part-time on Tuesdays from 6pm to 8pm",
    "I'm available for CS 3000 and CS 3200 Tuesdays from 6pm to 8pm",
    "I'm available for CS 3000 and CS 3200 and CS 3500 Tuesdays 6-8pm",
    "I'm available for CS 3000, CS 3200 Tuesdays 6-8pm",
    "I'm available for CS 3000, CS 3200, and CS 3500 Tuesdays 6-8pm",
    "I prefer Tuesdays from 6pm to 8pm",
    "I want classes on Tuesdays from 6pm to 8pm",
    "I'm open Tuesdays from 6pm to 8pm",
    "I'm open every Tuesday 6-8pm",
    "I'm open only on Tuesdays 6-8pm",
    "I'm open this Tuesday 6-8pm",
    "I'm open after work Tuesdays 6-8pm",
    "I'm open in the evening Tuesdays 6-8pm",
    "I'm open evenings Tuesdays 6-8pm",
    "I'm open at night Tuesdays 6-8pm",
    "I'm open anytime Tuesdays 6-8pm",
    "I'm open mostly Tuesdays 6-8pm",
    "I'm open during Tuesdays 6-8pm",
    "I am open every Tuesday 6-8pm",
    "I am open after work Tuesdays 6-8pm",
    "I am open Tuesdays 6-8pm",
    "My schedule is open Tuesdays 6-8pm",
    "I'd like Tuesdays from 6pm to 8pm",
    "I'd like classes on Tuesdays from 6pm to 8pm",
    "I'd like Tuesdays 6-8pm",
    "I'd really like Tuesdays 6-8pm",
    "I'd love to take classes Tuesdays 6-8pm",
    "I need some classes Tuesdays 6-8pm",
    "I’d like Tuesdays 6-8pm",
    "I am not busy Tuesdays from 6pm to 8pm",
    "I like classes Tuesdays 6-8pm",
    "I like evening classes Tuesdays 6-8pm",
    "I like online classes Tuesdays 6-8pm",
    "I like to take classes Tuesdays 6-8pm",
    "I love taking classes Tuesdays 6-8pm",
    "I like Tuesdays 6-8pm",
    "I really like Tuesdays 6-8pm",
    "I love Tuesdays 6-8pm",
    "I like Tuesday classes 6-8pm",
    "I like having classes on Tuesdays 6-8pm",
    "I like to have my classes Tuesdays 6-8pm",
    "I like evenings Tuesdays 6-8pm",
    "I'd love to have an online class Tuesdays 6-8pm",
    "I'd love to take CS 3000 Tuesdays 6-8pm",
    "I'd love to be on campus Tuesdays 6-8pm",
    "I'd love Tuesdays 6-8pm",
  ])("leaves reworded availability unblocked in %s", (text) => {
    const base = interpretPreferences("Mondays off, prefer mornings, " + restriction).preferences;
    const { preferences, draft, offers, summary } = interpretPreferences(text, base);
    expect(preferences).toEqual(base);
    expect(draft.blockedTimes).toEqual([]);
    expect(offers).toEqual([]);
    expect(summary.join(" ")).toMatch(/cannot.*availability/i);
    expect(preferenceRejectionBits(section("1", "CS", "3000", [2], 18, 20), preferences)).toBe(0);
  });

  it.each([
    ["I'm available on Mondays and work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I'm available Tuesdays from 6pm to 8pm and work Wednesdays from 1pm to 5pm", "work", Day.wednesday, 780, 1020],
    ["I'm available for CS 3000 Tuesdays 6-8pm and Robotics club Wednesdays 4-6pm", "Robotics club", Day.wednesday, 960, 1080],
    ["I'm free for class Mondays 9-11am but work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I prefer mornings and work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I prefer classes after 10am and work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I want online classes and choir Tuesdays from 6pm to 8pm", "choir", Day.tuesday, 1080, 1200],
    ["No classes before 10am and I want lunch and work Tuesdays 6pm to 8pm", "work", Day.tuesday, 1080, 1200],
    ["I would like mornings and I work Tuesdays from 6pm to 8pm", "I work", Day.tuesday, 1080, 1200],
    ["I would like lunch and choir Tuesdays 6-8pm", "choir", Day.tuesday, 1080, 1200],
    ["Open seats only and work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["Open lab Tuesdays from 2pm to 4pm", "Open lab", Day.tuesday, 840, 960],
    ["My job at Open Table is Tuesdays from 5pm to 9pm", "job at Open Table", Day.tuesday, 1020, 1260],
    ["I work the open shift Tuesdays 5-9pm", "I work the open shift", Day.tuesday, 1020, 1260],
    ["My club is open mic Tuesdays 6-8pm", "club is open mic", Day.tuesday, 1080, 1200],
    ["My job is open shift Tuesdays 5-9pm", "job is open shift", Day.tuesday, 1020, 1260],
    ["My lab is open lab Tuesdays 2-4pm", "lab is open lab", Day.tuesday, 840, 960],
    ["I prefer mornings or choir Tuesdays 6-8pm", "choir", Day.tuesday, 1080, 1200],
    ["I'd like mornings but work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I'm available for CS 3000 and CS 3200 and work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I'm not free Mondays nor work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
    ["I'm available Mondays 9-11am work Tuesdays 6-8pm", "work", Day.tuesday, 1080, 1200],
  ] as const)("keeps the named commitment in %s", (text, label, days, start, end) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.blockedTimes).toMatchObject([{ label, days, start, end, strength: "required", isEnabled: true }]);
  });

  it.each([
    "I love my dance class Tuesdays 6-8pm",
    "I need to attend my EMT class Tuesdays 6-8pm",
    "I need to teach a class Tuesdays 6-8pm",
    "I like pottery Tuesdays 6-8pm",
    "I like to swim Tuesdays 6-8pm",
    "I have work like tutoring Tuesdays 6-8pm",
    "My Like Minds club Tuesdays 6-8pm",
    "I'd love to go to choir Tuesdays 6-8pm",
    "I'd love to attend choir Tuesdays 6-8pm",
    "I would love to swim Tuesdays 6-8pm",
    "I'd really love to go to my dance class Tuesdays 6-8pm",
    "I like class council Tuesdays 6-8pm",
    "I love my evening dance class Tuesdays 6-8pm",
  ])("saves the commitment in %s", (text) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.blockedTimes).toMatchObject([{ days: Day.tuesday, start: 1080, end: 1200, strength: "required" }]);
    expect(preferences.blockedTimes[0]!.label).not.toBe("No classes");
    expect(summary).toEqual(["1 blocked time"]);
  });

  it.each([
    "I don't want to miss choir Tuesdays 6-8pm",
    "I can't miss choir Tuesdays 6-8pm",
  ])("keeps the commitment name in %s", (text) => {
    const { preferences } = interpretPreferences(text);
    expect(preferences.blockedTimes).toMatchObject([{ label: "choir", days: Day.tuesday, start: 1080, end: 1200 }]);
  });

  it.each([
    ["I want online not hybrid classes Tuesdays 6-8pm", "online"],
    ["I'd prefer online not in person classes Tuesdays 6-8pm", "online"],
    ["I want in person classes not online Tuesdays 6-8pm", "inPerson"],
  ] as const)("does not block hours for the format choice in %s", (text, format) => {
    const { preferences, draft } = interpretPreferences(text);
    expect(draft.blockedTimes).toEqual([]);
    expect(preferences.blockedTimes).toEqual([]);
    expect(preferences.format).toBe(format);
  });

  it.each([
    "I prefer not to have classes on Tuesdays from 6pm to 8pm",
    "I want to avoid Tuesdays from 6pm to 8pm",
    "I am not open Tuesdays from 6pm to 8pm",
    "I'd like to avoid Tuesdays from 6pm to 8pm",
    "I'd like to avoid classes on Tuesdays from 6pm to 8pm",
    "I'd like to skip Tuesdays from 6pm to 8pm",
    "I'd like not to have classes on Tuesdays from 6pm to 8pm",
    "I’d like to avoid Tuesdays from 6pm to 8pm",
    "I’d like to skip Tuesdays from 6pm to 8pm",
    "I’d like not to have classes on Tuesdays from 6pm to 8pm",
    "I would like to avoid Tuesdays from 6pm to 8pm",
    "I would like to skip Tuesdays from 6pm to 8pm",
    "I would like not to have classes on Tuesdays from 6pm to 8pm",
    "I prefer not having classes on Tuesdays from 6pm to 8pm",
    "I don't want classes on Tuesdays from 6pm to 8pm",
    "I want to skip Tuesdays from 6pm to 8pm",
    "I prefer no classes on Tuesdays from 6pm to 8pm",
    "I'd like no classes on Tuesdays from 6pm to 8pm",
    "I would like no classes on Tuesdays from 6pm to 8pm",
    "I want no classes on Tuesdays from 6pm to 8pm",
    "I'd prefer no classes on Tuesdays from 6pm to 8pm",
    "I'd like to not have classes on Tuesdays from 6pm to 8pm",
    "I'd like to avoid having classes on Tuesdays from 6pm to 8pm",
    "I'd like to avoid evening classes Tuesdays 6-8pm",
    "I don't want to have classes on Tuesdays from 6pm to 8pm",
    "I don't want to take classes on Tuesdays from 6pm to 8pm",
    "I do not want classes on Tuesdays from 6pm to 8pm",
    "I'd prefer not to have classes on Tuesdays from 6pm to 8pm",
    "I prefer to avoid Tuesdays from 6pm to 8pm",
    "This term I don't want classes on Tuesdays 6-8pm",
    "I really don't want classes Tuesdays 6-8pm",
    "Also I'd like to avoid Tuesdays 6-8pm",
    "I like to avoid classes on Tuesdays 6-8pm",
    "I'd love to avoid Tuesdays 6-8pm",
    "I'd love to not have classes Tuesdays 6-8pm",
    "I don't like classes Tuesdays 6-8pm",
    "I'm not available for CS 3000 Tuesdays from 6pm to 8pm",
    "I'm not free for CS 3000 Tuesdays from 6pm to 8pm",
    "I'm not open for CS 3000 Tuesdays from 6pm to 8pm",
  ])("treats %s as an exclusion", (text) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.blockedTimes).toMatchObject([
      { label: "No classes", days: Day.tuesday, start: 1080, end: 1200, strength: "required", isEnabled: true },
    ]);
    expect(summary).toEqual(["1 blocked time"]);
  });

  it("asks for clarification on an unlabeled range and still reads another wish", () => {
    const { preferences, summary } = interpretPreferences("Tuesdays from 6pm to 8pm, Fridays off");
    expect(preferences.blockedTimes).toEqual([]);
    expect(preferences.daysOff).toBe(Day.friday);
    expect(summary.join(" ")).toMatch(/commitment/);
  });

  it.each(["I can't take classes", "I'm not available", "I'm unavailable", "No classes"])(
    "still enforces explicit unavailability with %s", (prefix) => {
      const { preferences } = interpretPreferences(prefix + " on Tuesdays from 6pm to 8pm");
      expect(preferences.blockedTimes).toMatchObject([{ days: Day.tuesday, start: 1080, end: 1200, strength: "required" }]);
    },
  );

  it("enforces an active Friday block through midnight and skips an equivalent duplicate", () => {
    const base = interpretPreferences(restriction).preferences;
    const { preferences, offers, summary } = interpretPreferences(restriction, base);
    expect(preferences).toEqual(base);
    expect(offers).toEqual([]);
    expect(summary).toEqual(["Skipped duplicate time for No classes."]);
    expect(preferenceRejectionBits(section("2", "CS", "3000", [5], 14, 15), preferences)).toBe(0);
    expect(preferenceRejectionBits(section("3", "CS", "3000", [1], 16, 17), preferences)).toBe(0);
    expect(preferenceRejectionBits(fridayLecture, preferences)).toBe(filterReasonBit("blockedTime"));
    expect(preferenceRejectionBits(section("4", "CS", "3000", [5], 23 + 50 / 60, 24), preferences)).toBe(filterReasonBit("blockedTime"));
  });

  it.each([
    [false, "required", "Enable", "turned off"],
    [true, "preferred", "Make required", "only preferred"],
    [false, "preferred", "Enable and require", "turned off"],
  ] as const)("requests confirmation for a saved block (enabled %s, %s)", (isEnabled, strength, action, state) => {
    const base = interpretPreferences(restriction).preferences;
    const block = base.blockedTimes[0]!;
    block.isEnabled = isEnabled;
    block.strength = strength;
    const read = interpretPreferences(restriction, base);
    expect(read.preferences).toEqual(base);
    expect(read.summary).toEqual([`No classes (Fri, 3:00 PM to midnight) is ${state}. This restriction is not enforced until you confirm.`]);
    expect(read.offers).toMatchObject([{ id: block.id, action }]);
    expect(preferenceRejectionBits(fridayLecture, read.preferences)).toBe(0);
    const accepted = confirmBlock(read, block.id);
    expect(accepted.preferences.blockedTimes).toEqual([{ ...block, isEnabled: true, strength: "required" }]);
    expect(accepted.summary).toEqual(["No classes (Fri, 3:00 PM to midnight) is now required."]);
    expect(accepted.offers).toEqual([]);
    expect(preferenceRejectionBits(fridayLecture, accepted.preferences)).toBe(filterReasonBit("blockedTime"));
    expect(block).toMatchObject({ isEnabled, strength });
  });

  it("confirms one restriction at a time without duplicating offers", () => {
    const text = "No classes on Fridays before 9am or after 3pm";
    const base = interpretPreferences(text).preferences;
    for (const block of base.blockedTimes) block.isEnabled = false;
    const read = interpretPreferences(text + ", " + restriction, base);
    expect(read.offers).toHaveLength(2);
    const accepted = confirmBlock(read, read.offers[1]!.id);
    expect(accepted.offers).toEqual([read.offers[0]]);
    expect(accepted.preferences.blockedTimes.map((block) => block.isEnabled)).toEqual([false, true]);
  });

  it.each(["8pm-6pm", "8am-6am", "9am-9am", "25:00-18:00", "5pm-17:75",
    "18:00-07:00", "08:00-06:00", "18:00-0700", "08:00-6:00", "10:00-11:005"])(
    "reports the rejected choir range %s without claiming it was added", (range) => {
      const { preferences, summary, draft } = interpretPreferences("Choir Tue " + range);
      expect(preferences.blockedTimes).toEqual([]);
      expect(summary).toEqual([`Skipped invalid time range for Choir (${range.replace("-", " to ")}).`]);
      expect(draft.notes).toEqual(summary);
    },
  );

  it("names malformed commitments alongside the accepted count", () => {
    const { preferences, summary } = interpretPreferences("Choir Tue 6-8pm, Work Wed 10:00-11:345");
    expect(preferences.blockedTimes).toMatchObject([{ label: "Choir", days: Day.tuesday, start: 1080, end: 1200 }]);
    expect(summary).toEqual(["1 blocked time", "Skipped invalid time range for Work (10:00 to 11:345)."]);
  });

  it.each([
    ["Practice Tue 6:15-6:45 in the evening", 1095, 1125],
    ["Practice Tue 6-7 in the morning", 360, 420],
    ["Practice Tue 2:15 to 3:45 in the afternoon", 855, 945],
    ["Practice Tue 8-10 at night", 1200, 1320],
  ] as const)("shares the qualifier without reading a time band in %s", (text, start, end) => {
    const base = interpretPreferences("prefer mornings, no evenings").preferences;
    const { preferences, draft, summary } = interpretPreferences(text, base);
    expect(preferences.blockedTimes).toMatchObject([{ label: "Practice", days: Day.tuesday, start, end }]);
    expect(preferences.timeOfDay).toEqual(base.timeOfDay);
    expect(draft.preferredTimes).toEqual([]);
    expect(draft.avoidedTimes).toEqual([]);
    expect(summary).toEqual(["1 blocked time"]);
  });

  it("counts only accepted blocks and distinguishes saved and repeated times from invalid ranges", () => {
    const base = interpretPreferences("Choir Tue 6-8pm").preferences;
    const text = "choir Tue 6-8pm, Work Wed 1-5pm, Work Wed 1-5pm, Practice Fri 8pm-6pm";
    const { preferences, summary } = interpretPreferences(text, base);
    expect(preferences.blockedTimes.map((block) => block.label)).toEqual(["Choir", "Work"]);
    expect(summary).toEqual([
      "1 blocked time",
      "Skipped duplicate time for choir.",
      "Skipped duplicate time for Work.",
      "Skipped invalid time range for Practice (8pm to 6pm).",
    ]);
    expect(interpretPreferences("Choir Tue 6-8pm", base).summary).toEqual(["Skipped duplicate time for Choir."]);
  });

  it("applies the eight-range cap in input order across both kinds of restriction", () => {
    const clubs = Array.from({ length: 8 }, (_, i) => "Club" + i + " Mon 9-10am");
    const { preferences, summary } = interpretPreferences([restriction, ...clubs].join(", "));
    expect(preferences.blockedTimes.map((block) => block.label)).toEqual([
      "No classes", "Club0", "Club1", "Club2", "Club3", "Club4", "Club5", "Club6",
    ]);
    expect(preferenceRejectionBits(fridayLecture, preferences)).toBe(filterReasonBit("blockedTime"));
    expect(summary).toEqual(["8 blocked times", "Only the first 8 ranges were read."]);
  });

  it("preserves positions of interleaved exclusions, commitments and skipped availability", () => {
    const text = "Choir Tuesdays 6-8pm, I'm available Wednesdays 9-10am, Work Thu 2-4pm, " +
      restriction + ", Club Sun 9-10am, No classes on Mondays before 9am";
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.blockedTimes.map(({ label, days }) => [label, days])).toEqual([
      ["Choir", Day.tuesday], ["Work", Day.thursday], ["No classes", Day.friday],
      ["Club", Day.sunday], ["No classes", Day.monday],
    ]);
    expect(summary).toContain("5 blocked times");
    expect(summary.join(" ")).toMatch(/availability/);
  });

  it("summarizes only the times that fit both the description and schedule caps", () => {
    const batch = (name: string) => Array.from({ length: 9 }, (_, i) => name + i + " Mon 9-10am").join(", ");
    const first = interpretPreferences(batch("Club"));
    expect(first.preferences.blockedTimes).toHaveLength(8);
    expect(first.summary).toEqual(["8 blocked times", "Only the first 8 ranges were read."]);
    const second = interpretPreferences(batch("Work"), first.preferences);
    const third = interpretPreferences(batch("Practice"), second.preferences);
    expect(third.preferences.blockedTimes).toHaveLength(20);
    expect(third.summary).toEqual([
      "4 blocked times",
      "Only the first 8 ranges were read.",
      "Skipped extra times because the schedule is at its limit.",
    ]);
    const full = interpretPreferences("Choir Tue 6-8pm", third.preferences);
    expect(full.preferences).toEqual(third.preferences);
    expect(full.summary).toEqual(["Skipped extra times because the schedule is at its limit."]);
  });
});

describe("independent wishes", () => {
  it.each([
    "No morning classes, or afternoons",
    "No morning sections, or afternoons",
    "No morning courses, or afternoons",
    "No morning course or afternoons",
    "I can't do mornings or afternoons",
    "I cannot do mornings or afternoons",
  ])("carries avoidance through the list in %s", (text) => {
    const base = emptyPreferences();
    base.timeOfDay = { morning: "avoid", afternoon: "prefer", night: "prefer" };
    const { preferences, draft, summary } = interpretPreferences(text, base);
    expect(preferences.timeOfDay).toEqual({ earlyMorning: "avoid", morning: "avoid", afternoon: "avoid", night: "prefer" });
    expect(draft.preferredTimes).toEqual([]);
    expect(summary).toEqual(["Avoid Early morning, Morning, Afternoon"]);
  });

  it("distinguishes early classes from an earliest start", () => {
    const { preferences, summary } = interpretPreferences("No early classes");
    expect(preferences.timeOfDay).toEqual({ earlyMorning: "avoid", morning: "avoid" });
    expect(summary).toEqual(["Avoid Early morning, Morning"]);
    expect(interpretPreferences("prefer early mornings").summary).toEqual(["Prefer Early morning"]);
    expect(interpretPreferences("no earlier than 9am").summary).toEqual(["No classes before 9:00 AM"]);
    expect(interpretPreferences("no early classrooms").preferences).toEqual(emptyPreferences());
  });

  it.each([
    ["prefer early mornings", { earlyMorning: "prefer" }],
    ["prefer mornings", { morning: "prefer" }],
    ["no mornings", { earlyMorning: "avoid", morning: "avoid" }],
    ["No mornings and afternoons", { earlyMorning: "avoid", morning: "avoid", afternoon: "avoid" }],
    ["avoid afternoons or evenings", { afternoon: "avoid", evening: "avoid", night: "avoid" }],
    ["avoid noon, afternoons, and nights", { midday: "avoid", afternoon: "avoid", night: "avoid" }],
    ["no mornings and prefer afternoons", { earlyMorning: "avoid", morning: "avoid", afternoon: "prefer" }],
    ["prefer evenings and nights but avoid mornings", { evening: "prefer", night: "prefer", morning: "avoid", earlyMorning: "avoid" }],
    ["prefer noon", { midday: "prefer" }],
    ["prefer 12pm", { midday: "prefer" }],
    ["prefer afternoons", { afternoon: "prefer" }],
    ["avoid afternoons", { afternoon: "avoid" }],
    ["no evenings", { evening: "avoid", night: "avoid" }],
    ["prefer evenings but avoid nights", { evening: "prefer", night: "avoid" }],
    ["prefer night classes", { night: "prefer" }],
    ["no classes before 10am, Fridays off, prefer afternoons", { afternoon: "prefer" }],
    ["nothing after 5pm, prefer mornings", { morning: "prefer" }],
  ] as const)("keeps band cues distinct for %s", (description, bands) => {
    expect(interpretPreferences(description).preferences.timeOfDay).toEqual(bands);
  });

  it.each([
    ["No more than 5 hours of class each day", undefined, 300],
    ["up to three classes a day", 3, undefined],
    ["after 9, 2 classes and 4 hours per day", 2, 240],
    ["8 classes and twelve hours daily", 8, 720],
    ["daily max 2 classes and 5 hours", 2, 300],
    ["at most 2 classes per day and 4 hours per week", 2, undefined],
    ["I work 5 hours a week and take 3 classes each day", 3, undefined],
    ["I take 5 classes this term and want 2 hours per day", undefined, 120],
    ["I take 5 classes this term. Keep a lunch break every day", undefined, undefined],
    ["9 classes and 13 hours daily", undefined, undefined],
    ["two classes", undefined, undefined],
    ["after 3pm, fewer classes each day", undefined, undefined],
  ] as const)("associates quantities with their own units in %s", (description, classes, minutes) => {
    const { preferences } = interpretPreferences(description);
    expect(preferences.maxClassesPerDay).toBe(classes);
    expect(preferences.maxMinutesPerDay).toBe(minutes);
    expect(preferences.dayLayout).toBe("noPreference");
  });

  it.each([
    "I take 5 classes this term, max 2 hours per day",
    "2 hours per day, 5 classes this term",
    "5 classes this term, 2 hours per day",
    "2 hours per day, 5 classes",
  ])("keeps the saved class cap in %s", (text) => {
    const base = emptyPreferences();
    base.maxClassesPerDay = 3;
    base.maxMinutesPerDay = 180;
    const { preferences, draft, summary } = interpretPreferences(text, base);
    expect(preferences.maxClassesPerDay).toBe(3);
    expect(preferences.maxMinutesPerDay).toBe(120);
    expect(draft.maxClassesPerDay).toBeUndefined();
    expect(summary).toEqual(["Up to 2 hours a day"]);
  });

  it.each([
    "2 classes per day, 4 hours a week",
    "4 hours a week, 2 classes per day",
    "daily max 2 classes and 4 hours per week",
  ])("keeps the saved hour cap in %s", (text) => {
    const base = emptyPreferences();
    base.maxClassesPerDay = 3;
    base.maxMinutesPerDay = 180;
    const { preferences, draft, summary } = interpretPreferences(text, base);
    expect(preferences.maxClassesPerDay).toBe(2);
    expect(preferences.maxMinutesPerDay).toBe(180);
    expect(draft.maxHoursPerDay).toBeUndefined();
    expect(summary).toEqual(["Up to 2 classes a day"]);
  });

  it("enforces a fractional hour limit across courses down to the minute", () => {
    const { preferences, summary } = interpretPreferences("2.5 hours per day");
    expect(preferences.maxMinutesPerDay).toBe(150);
    expect(summary).toEqual(["Up to 2.5 hours a day"]);
    const first = course("CS", "3000", [section("1", "CS", "3000", [5], 9, 10.5)]);
    const second = course("CS", "3200", [
      section("2", "CS", "3200", [5], 11, 12),
      section("3", "CS", "3200", [5], 11, 12 + 1 / 60),
    ]);
    expect(generate([first, second], preferences).schedules.map((week) => week.crns)).toEqual([["1", "2"]]);
  });

  it("uses singular units for one class and one hour", () => {
    const { summary } = interpretPreferences("Max 1 class per day and 1 hour per day");
    expect(summary).toEqual(["Up to 1 class a day", "Up to 1 hour a day"]);
  });

  it.each([
    ["lunch break", { lunch: { minutes: 30 } }],
    ["time to walk", { breaks: "atLeast", minimumBreakMinutes: 15 }],
    ["avoid back-to-back classes", { breaks: "avoidBackToBack" }],
    ["compact schedule", { dayLayout: "fewerDays" }],
    ["spread classes out", { dayLayout: "spreadOut" }],
    ["open seats", { seats: "openOnly" }],
    ["wait list is fine", { seats: "waitlistOK" }],
  ] as const)("applies and acknowledges %s", (description, fields) => {
    const { preferences, summary } = interpretPreferences(description);
    expect(preferences).toMatchObject(fields);
    expect(summary.join(" ")).not.toContain("Nothing specific");
  });

  it.each([
    ["choir Tue 8-10pm", 1200, 1320],
    ["practice Tue 6-8am", 360, 480],
    ["Practice Tue 6:15-6:45am", 375, 405],
    ["Practice Tue 6:15-6:45pm", 1095, 1125],
    ["Practice Tue 7:00-7:30", 420, 450],
    ["Practice Tue 9:3-9:45 p.m.", 1263, 1305],
    ["club Tue 11-1pm", 660, 780],
    ["work Tue 1-5", 780, 1020],
    ["work Tue 18:00-8", 1080, 1200],
    ["work Tue 14:00 to 17:00", 840, 1020],
  ] as const)("handles the range in %s", (text, start, end) => {
    expect(interpretPreferences(text).preferences.blockedTimes).toMatchObject([{ start, end }]);
  });

  it("preserves an existing end when a new limit conflicts with the saved start", () => {
    const base = interpretPreferences("after 10, done by 5").preferences;
    const { preferences, summary } = interpretPreferences("nothing after 9am", base);
    expect(preferences).toEqual(base);
    expect(summary.join(" ")).not.toContain("Done by");
  });
});
