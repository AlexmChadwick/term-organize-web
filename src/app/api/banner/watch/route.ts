import { NextResponse } from "next/server";
import { refreshWatched } from "@/lib/banner-server";
import { catalogKey } from "@/lib/privacy";
import { WATCH_COURSE_LIMIT } from "@/lib/watch-data";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { term?: string; courses?: { subject: string; number: string }[] } | null;
  const term = body?.term ?? "";
  const courses = body?.courses;
  if (!Array.isArray(courses) || courses.length > WATCH_COURSE_LIMIT) {
    return NextResponse.json({ error: `Send at most ${WATCH_COURSE_LIMIT} courses per check.` }, { status: 400 });
  }
  if (!/^\d{6}$/.test(term) || !courses.length) return NextResponse.json({ error: "Nothing to check." }, { status: 400 });
  const keys = courses.flatMap((course) => catalogKey(course) ?? []);
  if (keys.length !== courses.length) return NextResponse.json({ error: "Invalid course." }, { status: 400 });
  try {
    const sections = await refreshWatched(term, keys);
    return NextResponse.json({ sections });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't check seats.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
