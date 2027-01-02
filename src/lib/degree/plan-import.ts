import { exportCode, normalizePlanLine, TITLE_LENGTH } from "@/lib/degree-format";
import { planTermMatches } from "@/lib/degree-logic";
import type { CourseKey } from "@/lib/models";
import type { DegreePlan, DegreePlanCourse, DegreePlanTerm } from "@/lib/requirements";
import { refreshRowCredits, sectionCreditBounds, type CourseCredits, type SectionCredits } from "@/lib/variable-credits";

export function matchingPlan(plans: readonly DegreePlan[], incoming: DegreePlan): DegreePlan | undefined {
  const normalized = (value?: string | null) => value?.trim().toLowerCase() ?? "";
  return plans
    .filter((plan) => normalized(plan.name) === normalized(incoming.name) && normalized(plan.program) === normalized(incoming.program))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

// View Plan has no row IDs. Compare full titles before considering its
// 30-character export format, which can hide the topic of a course.
function restoreRows(incoming: DegreePlanCourse[], previous: DegreePlanCourse[]): DegreePlanCourse[] {
  const signature = (row: DegreePlanCourse, title: string) => normalizePlanLine(`${exportCode(row)} | ${title}`);
  const full = (row: DegreePlanCourse) => signature(row, row.title);
  const printed = (row: DegreePlanCourse) => signature(row, row.title.slice(0, TITLE_LENGTH));
  const oldRows = Map.groupBy(previous, full);
  const newRows = Map.groupBy(incoming, full);
  const oldPrinted = Map.groupBy(previous, printed);
  const newPrinted = Map.groupBy(incoming, printed);

  function match(row: DegreePlanCourse): DegreePlanCourse | undefined {
    const key = full(row);
    const prefix = printed(row);
    const candidates = oldPrinted.get(prefix);
    const incomingCopies = newPrinted.get(prefix)!;
    const before = oldRows.get(key);
    const after = newRows.get(key)!;
    if (before) {
      // An exact short title can also be the printed form of another topic.
      // Distinct full titles remain safe to match even if their prefixes agree.
      const differentTitle = (other: DegreePlanCourse) => full(other) !== key;
      if (key === prefix && (candidates?.some(differentTitle) || incomingCopies.some(differentTitle))) return;
      if (before.length === 1 && after.length === 1) return before[0];
      // Pair identical copies in order only when none has disappeared.
      const sameHours = (other: DegreePlanCourse) => other.credits === row.credits;
      const oldCopies = before.filter(sameHours);
      const newCopies = after.filter(sameHours);
      return oldCopies.length === newCopies.length ? oldCopies[newCopies.indexOf(row)] : undefined;
    }

    if (candidates?.length !== 1 || incomingCopies.length !== 1) return;
    const old = candidates[0]!;
    if (newRows.has(full(old))) return;
    // At least one title must actually be the shortened form of the other.
    if (key === prefix || full(old) === prefix) return old;
  }

  return incoming.map((row) => {
    const old = match(row);
    if (!old) return row;
    // Keep the known topic so a later update cannot reuse this row for a
    // different course with the same printed prefix.
    const title = old.title.length > TITLE_LENGTH && full(row) === printed(old) ? old.title : row.title;
    return { ...row, title, id: old.id, creditLow: old.creditLow, creditHigh: old.creditHigh, crn: old.crn };
  });
}

export function preparePlanImport(
  incoming: DegreePlan,
  existing?: DegreePlan,
  catalog?: {
    termCode: string;
    course: (key: CourseKey) => CourseCredits | null | undefined;
    section?: (crn: string) => SectionCredits | null | undefined;
  },
): DegreePlan {
  const plan = { ...incoming };
  if (existing) {
    plan.id = existing.id;
    plan.createdAt = existing.createdAt;
    plan.isPrimary = existing.isPrimary;
    plan.catalogYear = existing.catalogYear;
    plan.catalogProgramPath = existing.catalogProgramPath;
    plan.catalogProgramTitle = existing.catalogProgramTitle;
    plan.concentrationID = existing.concentrationID;
    plan.substitutions = existing.substitutions;
    plan.courseEquivalences = existing.courseEquivalences;
  }
  const printed = (row: DegreePlanCourse) => ({ ...row, creditsFromImport: true });
  const completed = existing ? restoreRows(incoming.completed, existing.completed) : incoming.completed;
  plan.completed = completed.map(printed);
  // Section order cannot identify a surviving copy of a repeated semester.
  const section = (term: DegreePlanTerm) => `${term.season} ${term.year}`;
  const oldTerms = Map.groupBy(existing?.terms ?? [], section);
  const newTerms = Map.groupBy(incoming.terms, section);
  plan.terms = incoming.terms.map((term) => {
    const key = section(term);
    const matches = oldTerms.get(key);
    const old = matches?.length === 1 && newTerms.get(key)?.length === 1 ? matches[0] : undefined;
    const rows = old ? restoreRows(term.courses, old.courses) : term.courses;
    const termCatalog = catalog && planTermMatches(term, { code: catalog.termCode, bannerDescription: "" }) ? catalog : null;
    const courses = rows.map((row) => {
      if (!row.key || !termCatalog) return printed(row);
      const crn = row.crn?.trim();
      const bounds = crn ? sectionCreditBounds(row.key, termCatalog.section?.(crn)) : null;
      return refreshRowCredits(printed(row), termCatalog.course(row.key), bounds);
    });
    return { ...term, id: old?.id ?? term.id, courses };
  });
  return plan;
}
