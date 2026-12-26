import { courseKeyOf, keyId, type CourseKey, type CourseSection } from "./models";
import type { WatchItem } from "./user";
import { compareWatchlist } from "./watchlist";

export const watchBatchSize = 40;

/** Only publish complete terms. A partial response could mark unqueried CRNs missing. */
export async function fetchWatchlist(
  items: WatchItem[],
  load: (term: string, courses: CourseKey[]) => Promise<CourseSection[]>,
) {
  const groups = new Map<string, Map<string, CourseKey>>();
  for (const item of items) {
    const courses = groups.get(item.termCode) ?? new Map<string, CourseKey>();
    courses.set(keyId(item.courseKey), item.courseKey);
    groups.set(item.termCode, courses);
  }

  const live: Record<string, Record<string, CourseSection[]>> = {};
  const failedTerms: string[] = [];
  for (const [term, keys] of groups) {
    const courses = [...keys.values()];
    const byCourse: Record<string, CourseSection[]> = {};
    try {
      for (let i = 0; i < courses.length; i += watchBatchSize) {
        const sections = await load(term, courses.slice(i, i + watchBatchSize));
        for (const section of sections) {
          const id = keyId(courseKeyOf(section));
          (byCourse[id] ??= []).push(section);
        }
      }
      live[term] = byCourse;
    } catch {
      failedTerms.push(term);
    }
  }
  return { live, failedTerms };
}

/** Apply results only to watches still present and unchanged since the request started. */
export function compareCurrentWatches(start: WatchItem[], current: WatchItem[], live: Parameters<typeof compareWatchlist>[1]) {
  const requested = new Set(start);
  const unchanged = current.filter(item => requested.has(item));
  const outcome = compareWatchlist(unchanged, live);
  const updates = new Map(unchanged.map((item, i) => [item, outcome.items[i]!]));
  return { ...outcome, items: current.map(item => updates.get(item) ?? item) };
}
