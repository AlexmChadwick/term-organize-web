import { describe, expect, it } from "vitest";
import { interpretPreferences } from "./nl";
import { emptyPreferences } from "./preferences";

describe("natural language time bounds", () => {
  it.each([
    "no classes before", "nothing before", "not before", "start after", "starting at",
    "no earlier than", "after", "I can’t do classes before",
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
    ["nothing after 5 and after 9", 540, 1020],
    ["AFTER 9:15 a.m. but NOTHING AFTER 5:45 P.M.", 555, 1065],
    ["after 930, before 1800", 570, 1080],
    ["after 07:30, no later than 16:00", 450, 960],
    ["start at noon, end by midnight", 720, 1440],
    ["after 12am, before 12pm", 0, 720],
    ["after 1, done by 5:30", 780, 1050],
  ] as const)("handles %s", (description, start, end) => {
    const { preferences } = interpretPreferences(description);
    expect(preferences.earliestStart?.minutes).toBe(start);
    expect(preferences.latestEnd?.minutes).toBe(end);
    expect(preferences.timeOfDay).toEqual({});
  });

  it.each(["25", "13pm", "0am", "24:01", "9:60", "9:3", "1260", "12345", "10abc", "soon"])(
    "rejects invalid clock %s without reading a prefix", (clock) => {
      const { preferences } = interpretPreferences("after " + clock + ", done by " + clock);
      expect(preferences.earliestStart).toBeFalsy();
      expect(preferences.latestEnd).toBeFalsy();
    },
  );

  it.each(["after midnight", "after 24:00", "done by 12am", "thereafter 5pm"])("ignores %s", (text) => {
    expect(interpretPreferences(text).preferences).toEqual(emptyPreferences());
  });

  it.each(["after 10, done by 10", "after 10, done by 9"])("drops inconsistent ends in %s", (text) => {
    const { preferences, summary } = interpretPreferences(text);
    expect(preferences.latestEnd).toBeFalsy();
    expect(summary).toEqual(["No classes before 10:00 AM"]);
  });

  it.each([
    ["Ideally nothing before 10", "preferred"],
    ["I’d like to start after 10", "preferred"],
    ["If it's possible, after 10", "required"],
    ["I need to start after 10 if possible", "required"],
    ["prefer after 10 and ideally done by 5", "preferred"],
    ["prefer after 10 but nothing after 5", "required"],
    ["after 10\nI'd like Fridays off", "required"],
  ] as const)("grounds strength clause by clause for %s", (description, strength) => {
    const { preferences } = interpretPreferences(description);
    expect(preferences.earliestStart?.strength).toBe(strength);
    if (preferences.latestEnd) expect(preferences.latestEnd.strength).toBe(strength);
  });
});
