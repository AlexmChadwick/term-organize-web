import { describe, expect, it } from "vitest";
import { DAILY_CLASS_LIMIT, DAILY_MINUTE_LIMIT, emptyPreferences, normalizePreferences, workloadEditValue } from "./preferences";

describe("workload edit hardening", () => {
  it("rejects blur text that is not a finite number", () => {
    for (const pending of ["", "   ", "abc", "NaN", "Infinity", "-Infinity", "1e999"]) {
      expect(workloadEditValue(pending, DAILY_CLASS_LIMIT.min, DAILY_CLASS_LIMIT.max), pending).toBeNull();
    }
  });

  it("clamps finite blur text into the supported range", () => {
    expect(workloadEditValue("999", DAILY_CLASS_LIMIT.min, DAILY_CLASS_LIMIT.max)).toBe(DAILY_CLASS_LIMIT.max);
    expect(workloadEditValue("0", DAILY_CLASS_LIMIT.min, DAILY_CLASS_LIMIT.max)).toBe(DAILY_CLASS_LIMIT.min);
    expect(workloadEditValue("3.6", DAILY_CLASS_LIMIT.min, DAILY_CLASS_LIMIT.max)).toBe(4);
    expect(workloadEditValue(" 3 ", DAILY_CLASS_LIMIT.min, DAILY_CLASS_LIMIT.max)).toBe(3);
    expect(workloadEditValue("136", DAILY_MINUTE_LIMIT.min, DAILY_MINUTE_LIMIT.max)).toBe(136);
  });

  it("drops non-finite stored daily limits", () => {
    const base = emptyPreferences();
    expect(normalizePreferences({ ...base, maxClassesPerDay: NaN }).maxClassesPerDay).toBeNull();
    expect(normalizePreferences({ ...base, maxClassesPerDay: Infinity }).maxClassesPerDay).toBeNull();
    expect(normalizePreferences({ ...base, maxMinutesPerDay: NaN }).maxMinutesPerDay).toBeNull();
    expect(normalizePreferences({ ...base, maxMinutesPerDay: -Infinity }).maxMinutesPerDay).toBeNull();
  });

  it("keeps finite stored daily limits inside the supported range", () => {
    const base = emptyPreferences();
    expect(normalizePreferences({ ...base, maxClassesPerDay: 3 }).maxClassesPerDay).toBe(3);
    expect(normalizePreferences({ ...base, maxMinutesPerDay: 135 }).maxMinutesPerDay).toBe(135);
    expect(normalizePreferences({ ...base, maxClassesPerDay: 0 }).maxClassesPerDay).toBeNull();
    expect(normalizePreferences({ ...base, maxMinutesPerDay: 30 }).maxMinutesPerDay).toBeNull();
  });
});
