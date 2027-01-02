import { NextResponse } from "next/server";
import { COURSE_KEY_LIMIT } from "@/lib/course-catalog-limits";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { parseCourseKey, type CourseKey } from "@/lib/models";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function courseKey(value: unknown): CourseKey | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { subject?: unknown; number?: unknown };
  if (typeof record.subject !== "string" || typeof record.number !== "string") return null;
  return parseCourseKey(`${record.subject} ${record.number}`);
}

/** Catalog entries, NUpath attributes, and prerequisite evidence for courses the open term may not list. */
export async function POST(request: Request) {
  let body: {
    keys?: unknown;
    attributes?: unknown;
    suggest?: unknown;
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
    const key = typeof item === "string" ? parseCourseKey(item) : courseKey(item);
    if (!key) continue;
    const id = `${key.subject} ${key.number}`;
    if (seen.has(id)) continue;
    seen.add(id);
    keys.push(key);
    if (keys.length >= COURSE_KEY_LIMIT) break;
  }
  if (!keys.length) return NextResponse.json({ error: "Name at least one course." }, { status: 400 });

  try {
    const result = await lookupCourseCatalog({
      keys,
      withAttributes: body.attributes === true,
      suggest: body.suggest === true,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't read Banner's course catalog.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
