import { NextResponse } from "next/server";
import { refreshWatched } from "@/lib/banner-server";
import { watchBatchSize } from "@/lib/watch-refresh";
import { isWatchCourse, isWatchTerm } from "@/lib/watch-validation";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const { term, courses } = (await request.json().catch(() => null)) ?? {};
  if (!isWatchTerm(term) || !Array.isArray(courses) || !courses.length || !courses.every(isWatchCourse)) {
    return NextResponse.json({ error: "Provide a term and valid courses." }, { status: 400 });
  }
  if (courses.length > watchBatchSize) return NextResponse.json({ error: "Too many courses." }, { status: 400 });
  try {
    const sections = await refreshWatched(term, courses);
    return NextResponse.json({ sections });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't check seats.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
