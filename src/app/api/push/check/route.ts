import { NextResponse } from "next/server";
import { isReceipt, normalizeSubscription } from "@/lib/push-logic";
import { reconcilePushChecks } from "@/lib/push-store";
import { isWatchItem } from "@/lib/watch-validation";

export const dynamic = "force-dynamic";

/** Read a baseline, or commit checks against observed versions. Never change membership here. */
export async function POST(request: Request) {
  const { subscription, checks, receipts } = await request.json().catch(() => null) ?? {};
  const record = normalizeSubscription(subscription, [], 15);
  if (!record || (receipts !== undefined && (checks !== undefined || !Array.isArray(receipts) ||
      receipts.length > 40 || !receipts.every(isReceipt))) ||
      (checks !== undefined && (!Array.isArray(checks) || checks.length > 40 ||
      !checks.every(item => isWatchItem(item) && item.checkVersion !== undefined)))) {
    return NextResponse.json({ error: "Invalid seat checks." }, { status: 400 });
  }
  const result = await reconcilePushChecks(record, checks, receipts);
  if (!result) return NextResponse.json({ missing: true, error: "Subscription not found." }, { status: 404 });
  return NextResponse.json(result);
}
