/** Offline benchmarks. Use the same data and Node version for both runs. */
import { CatalogIndex } from "@/lib/catalog-index";
import { listStoredTermCodes, loadBestCatalog } from "@/lib/catalog-store";
import { ruleResults, runDegreeAudit } from "@/lib/degree/audit";
import { courseAttributes } from "@/lib/degree/nupath";
import { CourseEquivalences } from "@/lib/equivalences";
import { courseKeyOf, emptyScheduleFilters, emptySearchFilters, keyId, type TermCatalog } from "@/lib/models";
import { emptyPreferences } from "@/lib/preferences";
import type { CourseOption, DegreePlan, ProgramRequirements, RequirementRule } from "@/lib/requirements";
import { courseInput, generateSchedules, STANDARD_LIMITS } from "@/lib/schedule/generator";
import { searchCatalog } from "@/lib/search";

async function largestCatalog() {
  let largest: TermCatalog | null = null;
  for (const code of await listStoredTermCodes()) {
    const catalog = await loadBestCatalog(code);
    if (catalog && (!largest || catalog.sections.length > largest.sections.length)) largest = catalog;
  }
  if (!largest) throw new Error("No locally stored catalog");
  return largest;
}

function measure<T>(name: string, run: () => T, describe: (value: T) => string, samples = 15) {
  let result = run();
  run();
  const times = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    result = run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(`${name}: ${times[Math.floor(samples / 2)]!.toFixed(2)} ms median (${samples} samples), ${describe(result)}`);
  return result;
}

const catalog = await largestCatalog();
console.log(`Node ${process.version}, term ${catalog.term.code}, ${catalog.courses.length} courses, ${catalog.sections.length} sections`);
const index = measure("Index", () => CatalogIndex.build(catalog), (value) => `${value.documents.length} documents`, 5);

const filters = emptySearchFilters();
for (const text of ["cs 30", "algoritms", "linear algebra"]) {
  measure(`Search ${text}`, () => searchCatalog(index, text, filters, "relevance"), (r) => `${r.results.length} hits, first ${r.results[0]?.id}`);
}
measure("Open seats by title", () => searchCatalog(index, "", { ...filters, openSeatsOnly: true }, "title"), (r) => `${r.results.length} hits`);

// Three large courses with timed meetings, including courses with over 32 sections.
// Fix the amount of work so machine speed cannot change the sample.
const inputs = index.courses.map(courseKeyOf)
  .map((key) => courseInput(key, index.sectionsOf(key)))
  .filter((input) => input.sections.some((s) => s.meetings.some((m) => m.days && m.start != null)))
  .sort((a, b) => b.sections.length - a.sections.length)
  .slice(0, 3);
const limits = { ...STANDARD_LIMITS, timeBudget: 60, allowSampling: false };
const preferences = { ...emptyPreferences(), gaps: "compact" as const };
measure(`Generate ${inputs.map((i) => keyId(i.key)).join(", ")}`,
  () => generateSchedules(inputs, emptyScheduleFilters(), preferences, "best", limits),
  (r) => {
    if (!r.isExhaustive || !r.schedules.length) throw new Error("Expected nonempty exhaustive generation");
    return `${r.totalFound} feasible, ${r.schedules.length} ranked, best ${r.schedules[0]!.score}`;
  });

// Synthetic plan and program. Spread the cached courses over 24 choice lists
// and use actual attributes and cross-lists without loading any user records.
const keys = index.courses.map(courseKeyOf);
const rows = keys.slice(0, 48).map((key, i) => ({ id: String(i), key, label: keyId(key), title: index.course(key)!.title, credits: 4 }));
const plan: DegreePlan = {
  id: "bench", name: "Benchmark", completed: rows.slice(0, 24),
  terms: [{ id: "term", year: 2026, season: "fall", courses: rows.slice(24) }],
  substitutions: [], courseEquivalences: [], createdAt: 0, updatedAt: 0, isPrimary: true,
};
const lists = Array.from({ length: 24 }, (): CourseOption[] => []);
keys.forEach((key, i) => lists[i % lists.length]!.push({ alternatives: [[key]] }));
const rules: RequirementRule[] = lists.map((options, i) => ({
  id: String(i), label: `Choice ${i}`, notes: [],
  kind: { type: "choose", count: 2, options, ranges: [] },
}));
const requirements: ProgramRequirements = {
  year: { startYear: 2026 }, program: { title: "Benchmark", path: "" }, fetchedAt: 0, courseTitles: {},
  sections: [{ id: "section", title: "Benchmark", isConcentration: false, notes: ["Complete the NUpath requirements."],
    groups: [{ id: "group", rules, notes: [] }] }],
};
const equivalences = CourseEquivalences.crossListedIn(index);
const attributes = courseAttributes(Object.fromEntries(rows.map(({ key }) => [keyId(key), index.course(key)!.attributes])));
measure("Degree audit", () => runDegreeAudit(plan, requirements, equivalences, attributes),
  (r) => `${ruleResults(r).length} rules, ${r.completedHours + r.plannedHours} credits, ${r.unused.length} unused`);
