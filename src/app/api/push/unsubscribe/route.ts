import { NextResponse } from "next/server";
import { isPushRevision } from "@/lib/push-logic";
import { removePushSubscription } from "@/lib/push-store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown; revision?: unknown } | null;
  if (typeof body?.endpoint !== "string" || !body.endpoint.startsWith("https://") || !isPushRevision(body.revision)) {
    return NextResponse.json({ error: "Invalid endpoint or revision." }, { status: 400 });
  }
  const removed = await removePushSubscription(body.endpoint, body.revision);
  if (!removed) return NextResponse.json({ error: "Outdated subscription update." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
