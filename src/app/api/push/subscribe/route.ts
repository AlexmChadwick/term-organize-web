import { NextResponse } from "next/server";
import { isPushRevision, normalizeSubscription } from "@/lib/push-logic";
import { ensurePushSender, vapidConfig } from "@/lib/push-sender";
import { upsertPushSubscription } from "@/lib/push-store";

export const dynamic = "force-dynamic";

/** Saves a browser push subscription and the sections it should watch. */
export async function POST(request: Request) {
  if (!vapidConfig()) return NextResponse.json({ error: "Web Push is not configured." }, { status: 503 });
  const body = (await request.json().catch(() => null)) as {
    subscription?: unknown;
    watchlist?: unknown;
    intervalMinutes?: number;
    revision?: unknown;
    baseRevision?: unknown;
  } | null;
  const watchlist = Array.isArray(body?.watchlist) ? body.watchlist.slice(0, 40) : null;
  const record = normalizeSubscription(body?.subscription, watchlist, body?.intervalMinutes ?? 15);
  if (!record || !isPushRevision(body?.revision) || (body.baseRevision !== 0 && !isPushRevision(body.baseRevision))) {
    return NextResponse.json({ error: "That push subscription is incomplete." }, { status: 400 });
  }
  const saved = await upsertPushSubscription({ ...record, revision: body.revision }, body.baseRevision);
  if (!saved) return NextResponse.json({ error: "Outdated subscription update." }, { status: 409 });
  ensurePushSender();
  return NextResponse.json({ ok: true, watchlist: saved });
}
