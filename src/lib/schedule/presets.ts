/** SchedulePreset from SchedulePreferences.swift. */
import { Day } from "@/lib/models";
import { TIME_BANDS, type SchedulePreferences } from "@/lib/preferences";

export const SCHEDULE_PRESETS = [
  { id: "morningPerson", label: "Morning person", detail: "Prefer classes before noon and avoid evenings." },
  { id: "nightOwl", label: "Night owl", detail: "Avoid mornings and prefer afternoons and evenings." },
  { id: "longWeekends", label: "Long weekends", detail: "Prefer Fridays off and as few days on campus as possible." },
  { id: "compactDays", label: "Compact days", detail: "Prefer few days on campus and short gaps between classes." },
] as const;

type Preset = (typeof SCHEDULE_PRESETS)[number]["id"];

const PRESET_BANDS = {
  morningPerson: { earlyMorning: "prefer", morning: "prefer", evening: "avoid", night: "avoid" },
  nightOwl: { earlyMorning: "avoid", morning: "avoid", afternoon: "prefer", evening: "prefer", night: "prefer" },
} as const;

export function presetApplied(preset: Preset, p: SchedulePreferences): boolean {
  if (preset === "longWeekends") return (p.daysOff & Day.friday) !== 0 && p.dayLayout === "fewerDays";
  if (preset === "compactDays") return p.dayLayout === "fewerDays" && p.gaps === "compact";
  const bands: SchedulePreferences["timeOfDay"] = PRESET_BANDS[preset];
  return Object.keys(p.timeOfDay).length === Object.keys(bands).length &&
    TIME_BANDS.every((band) => p.timeOfDay[band] === bands[band]);
}

export function togglePreset(preset: Preset, p: SchedulePreferences): SchedulePreferences {
  const clear = presetApplied(preset, p);
  if (preset === "morningPerson" || preset === "nightOwl") {
    return { ...p, timeOfDay: clear ? {} : { ...PRESET_BANDS[preset] } };
  }
  // Both layout presets need fewer days. Keep it while the other is active.
  if (preset === "longWeekends") {
    return {
      ...p,
      daysOff: clear ? p.daysOff & ~Day.friday : p.daysOff | Day.friday,
      dayLayout: clear && p.gaps !== "compact" ? "noPreference" : "fewerDays",
    };
  }
  return {
    ...p,
    gaps: clear ? "noPreference" : "compact",
    dayLayout: clear && !(p.daysOff & Day.friday) ? "noPreference" : "fewerDays",
  };
}
