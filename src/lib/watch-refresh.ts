import { keyId, type CourseKey, type CourseSection } from "./models";
import { watchId, type WatchItem } from "./user";
import { isCRN, isWatchCourse } from "./watch-validation";
import { compareWatchlist, reconcileWatchChecks } from "./watchlist";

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

  const live = new Map<string, Record<string, CourseSection[]>>();
  const failedTerms: string[] = [];
  for (const [term, keys] of groups) {
    const courses = [...keys.values()];
    const byCourse = new Map<string, CourseSection[]>();
    const seen = new Set<string>();
    try {
      for (let i = 0; i < courses.length; i += watchBatchSize) {
        const batch = courses.slice(i, i + watchBatchSize);
        const requested = new Set(batch.map(keyId));
        const sections = await load(term, batch);
        for (const section of sections) {
          if (!isWatchCourse(section) || !requested.has(keyId(section)) || !isCRN(section.crn) || seen.has(section.crn) ||
              typeof section.classType !== "string" || typeof section.sectionNumber !== "string" ||
              ![section.seatsRemaining, section.seatCapacity, section.waitlistCount, section.waitlistRemaining].every(Number.isSafeInteger)) {
            throw new Error("Invalid seat check result.");
          }
          seen.add(section.crn);
          const id = keyId(section);
          const rows = byCourse.get(id) ?? [];
          rows.push(section);
          byCourse.set(id, rows);
        }
      }
      live.set(term, Object.fromEntries(byCourse));
    } catch {
      failedTerms.push(term);
    }
  }
  return { live: Object.fromEntries(live), failedTerms };
}

/** Object identity changes when rereading shared storage. Match the creation and baseline instead. */
export function sameWatchBaseline(before: WatchItem | undefined, item: WatchItem): boolean {
  return before?.addedAt === item.addedAt && before.checkGeneration === item.checkGeneration
    && before.checkVersion === item.checkVersion
    && before.lastSeatsRemaining === item.lastSeatsRemaining && before.lastWaitlistRemaining === item.lastWaitlistRemaining
    && before.missing === item.missing && before.notifyOnWaitlist === item.notifyOnWaitlist
    && before.pendingDelivery === item.pendingDelivery;
}

/** Apply results only to watches still present and unchanged since the request started. */
export function compareCurrentWatches(
  start: WatchItem[],
  current: WatchItem[],
  live: Parameters<typeof compareWatchlist>[1],
  saved: WatchItem[] = [],
) {
  const requested = new Map(start.map(item => [watchId(item), item]));
  const unchanged = current.filter(item => live[item.termCode] && sameWatchBaseline(requested.get(watchId(item)), item));
  const outcome = compareWatchlist(reconcileWatchChecks(unchanged, saved), live, Date.now(), "pending");
  const changes = new Map(unchanged.map((item, i) => [watchId(item), outcome.items[i]!]));
  return { ...outcome, changes, items: current.map(item => changes.get(watchId(item)) ?? item) };
}
