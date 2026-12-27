import { courseLine, normalizePlanLine } from "@/lib/degree-format";
import { planTermMatches } from "@/lib/degree-logic";
import type { CourseKey } from "@/lib/models";
import type { DegreePlan, DegreePlanCourse, DegreePlanTerm } from "@/lib/requirements";
import { refreshRowCredits } from "@/lib/variable-credits";

export function matchingPlan(plans: readonly DegreePlan[], incoming: DegreePlan): DegreePlan | undefined {
  const normalized = (value?: string | null) => value?.trim().toLowerCase() ?? "";
  return plans
    .filter((plan) => normalized(plan.name) === normalized(incoming.name) && normalized(plan.program) === normalized(incoming.program))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

// View Plan has no row IDs. Match the printed rows within each section, in
// order. If an identical copy disappeared, leave its substitutions unmatched
// instead of silently applying them to a surviving copy.
function restoreRows(incoming: DegreePlanCourse[], previous: DegreePlanCourse[]): DegreePlanCourse[] {
  // A single course with this title can change hours. For multiple copies
  // distinguish them by the printed hours before pairing identical rows.
  const signature = (row: DegreePlanCourse) => normalizePlanLine(courseLine({ ...row, credits: 0 }));
  const oldRows = Map.groupBy(previous, signature);
  const newRows = Map.groupBy(incoming, signature);
  return incoming.map((row) => {
    const key = signature(row);
    let before = oldRows.get(key);
    let after = newRows.get(key)!;
    if (!before) return row;
    if (before.length > 1 || after.length > 1) {
      const sameHours = (other: DegreePlanCourse) => other.credits.toFixed(1) === row.credits.toFixed(1);
      before = before.filter(sameHours);
      after = after.filter(sameHours);
    }
    if (before.length !== after.length) return row;
    const old = before[after.indexOf(row)]!;
    return { ...row, id: old.id, creditLow: old.creditLow, creditHigh: old.creditHigh, crn: old.crn };
  });
}

export function preparePlanImport(
  incoming: DegreePlan,
  existing?: DegreePlan,
  catalog?: {
    termCode: string;
    course: (key: CourseKey) => { minCredits: number; maxCredits: number; defaultCredits?: number | null } | null | undefined;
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
      const course = row.key && termCatalog?.course(row.key);
      return refreshRowCredits(printed(row), course);
    });
    return { ...term, id: old?.id ?? term.id, courses };
  });
  return plan;
}
