import { NextResponse } from "next/server";
import { BannerHttpError } from "@/lib/banner-server";
import { bannerHttpMessage } from "@/lib/catalog-errors";

export function catalogErrorResponse(error: unknown, fallback: string) {
  if (error instanceof BannerHttpError && Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
    return NextResponse.json({ error: bannerHttpMessage(error.status) }, { status: error.status });
  }
  return NextResponse.json({ error: fallback }, { status: 502 });
}
