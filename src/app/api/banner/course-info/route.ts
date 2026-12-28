import { NextResponse } from "next/server";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { parseCourseKey, type CourseKey } from "@/lib/models";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const KEY_LIMIT = 80;

function courseKey(value: unknown): CourseKey | null {
  if (typeof value === "string") return parseCourseKey(value);
  if (!value || typeof value !== "object") return null;
  const record = value as { subject?: unknown; number?: unknown };
  if (typeof record.subject !== "string" || typeof record.number !== "string") return null;
  return parseCourseKey(`${record.subject} ${record.number}`);
}

/** Public catalog entries, NUpath attributes and evidence for local renumbering suggestions. */
export async function POST(request: Request) {
  let body: {
    keys?: unknown;
    attributes?: unknown;
    suggest?: unknown;
    attributeEquivalences?: unknown;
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

  const attributeEquivalences: [CourseKey, CourseKey][] = [];
  if (body.attributes === true && Array.isArray(body.attributeEquivalences)) {
    for (const pair of body.attributeEquivalences) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const course = courseKey(pair[0]);
      const countsAs = courseKey(pair[1]);
      if (course && countsAs) attributeEquivalences.push([course, countsAs]);
    }
  }
  const alsoComparing: CourseKey[] = [];
  if (body.suggest === true && Array.isArray(body.alsoComparing)) {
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
      attributeEquivalences,
      alsoComparing,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't read Banner's course catalog.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
