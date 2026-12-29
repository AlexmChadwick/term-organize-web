import { NextResponse } from "next/server";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { TITLE_COMPARISON_LIMIT, uniquePlanKeys } from "@/lib/degree/suggestions";
import { keyId, parseCourseKey, type CourseKey } from "@/lib/models";
import { catalogKey } from "@/lib/privacy";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const KEY_LIMIT = 80;

function courseKey(value: unknown): CourseKey | null {
  return catalogKey(typeof value === "string" ? parseCourseKey(value) : value);
}

function courseKeys(value: unknown, limit: number): CourseKey[] {
  if (!Array.isArray(value)) return [];
  const keys = new Map<string, CourseKey>();
  for (const item of value) {
    const key = courseKey(item);
    if (key) keys.set(keyId(key), key);
    if (keys.size >= limit) break;
  }
  return [...keys.values()];
}

function equivalencePairs(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((pair) => {
    const course = courseKey(pair?.course);
    const countsAs = courseKey(pair?.countsAs);
    return course && countsAs ? [{ course, countsAs }] : [];
  });
}

/** Catalog entries, NUpath attributes, and retired-course suggestions for courses the open term may not list. */
export async function POST(request: Request) {
  let body: {
    keys?: unknown;
    attributes?: unknown;
    suggest?: unknown;
    courseEquivalences?: unknown;
    catalogTitles?: unknown;
    planKeys?: unknown;
    alsoComparing?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Expected a list of courses." }, { status: 400 });
  }
  const keys = courseKeys(body.keys, KEY_LIMIT);
  if (!keys.length) return NextResponse.json({ error: "Name at least one course." }, { status: 400 });

  const catalogTitles: Record<string, string> = {};
  if (body.catalogTitles && typeof body.catalogTitles === "object") {
    for (const [id, title] of Object.entries(body.catalogTitles as Record<string, unknown>)) {
      if (typeof title === "string" && title.trim()) catalogTitles[id] = title;
    }
  }
  const alsoComparing = uniquePlanKeys([
    ...courseKeys(body.planKeys, TITLE_COMPARISON_LIMIT),
    ...courseKeys(body.alsoComparing, TITLE_COMPARISON_LIMIT),
  ]);

  try {
    const result = await lookupCourseCatalog({
      keys,
      withAttributes: body.attributes === true,
      suggest: body.suggest === true,
      plan: { completed: [], terms: [], courseEquivalences: equivalencePairs(body.courseEquivalences) },
      catalogTitles,
      alsoComparing,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Couldn't read Banner's course catalog." }, { status: 502 });
  }
}
