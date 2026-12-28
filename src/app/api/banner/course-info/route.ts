import { NextResponse } from "next/server";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { parseCourseKey, type CourseKey } from "@/lib/models";
import { catalogKey } from "@/lib/privacy";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const KEY_LIMIT = 80;

function courseKey(value: unknown): CourseKey | null {
  return catalogKey(typeof value === "string" ? parseCourseKey(value) : value);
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
    alsoComparing?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Expected a list of courses." }, { status: 400 });
  }
  const keys: CourseKey[] = [];
  const seen = new Set<string>();
  const rawKeys = Array.isArray(body.keys) ? body.keys : [];
  for (const item of rawKeys) {
    const key = courseKey(item);
    if (!key) continue;
    const id = `${key.subject} ${key.number}`;
    if (seen.has(id)) continue;
    seen.add(id);
    keys.push(key);
    if (keys.length >= KEY_LIMIT) break;
  }
  if (!keys.length) return NextResponse.json({ error: "Name at least one course." }, { status: 400 });

  const catalogTitles: Record<string, string> = {};
  if (body.catalogTitles && typeof body.catalogTitles === "object") {
    for (const [id, title] of Object.entries(body.catalogTitles as Record<string, unknown>)) {
      if (typeof title === "string" && title.trim()) catalogTitles[id] = title;
    }
  }
  const alsoComparing: CourseKey[] = [];
  if (Array.isArray(body.alsoComparing)) {
    for (const item of body.alsoComparing) {
      const key = courseKey(item);
      if (key) alsoComparing.push(key);
      if (alsoComparing.length >= 200) break;
    }
  }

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
