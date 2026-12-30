import { NextResponse } from "next/server";
import { COURSE_INFO_BATCH_SIZE } from "@/lib/course-info-api";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { keyId, parseCourseKey, type CourseKey } from "@/lib/models";
import { catalogKey } from "@/lib/privacy";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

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
  const keys = courseKeys(body.keys, COURSE_INFO_BATCH_SIZE);
  if (!keys.length) return NextResponse.json({ error: "Name at least one course." }, { status: 400 });

  try {
    const result = await lookupCourseCatalog({
      keys,
      withAttributes: body.attributes === true,
      suggest: body.suggest === true,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Couldn't read Banner's course catalog." }, { status: 502 });
  }
}
