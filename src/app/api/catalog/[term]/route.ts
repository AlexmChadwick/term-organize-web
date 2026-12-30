import { NextResponse } from "next/server";
import { buildTermCatalog } from "@/lib/banner-server";
import { CATALOG_BUILD_ERROR } from "@/lib/catalog-errors";
import { loadBestCatalog } from "@/lib/catalog-store";
import { catalogErrorResponse } from "./error-response";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(_request: Request, context: { params: Promise<{ term: string }> }) {
  const { term } = await context.params;
  if (!/^\d{6}$/.test(term)) return NextResponse.json({ error: "Unknown term." }, { status: 404 });
  const catalog = await loadBestCatalog(term);
  if (!catalog) return NextResponse.json({ error: `No catalog for ${term}.` }, { status: 404 });
  return NextResponse.json(catalog, {
    headers: { "Cache-Control": "private, max-age=60" },
  });
}

/** Builds a full catalog for any term Banner lists and stores it for later requests. */
export async function POST(request: Request, context: { params: Promise<{ term: string }> }) {
  const { term } = await context.params;
  if (!/^\d{6}$/.test(term)) return NextResponse.json({ error: "Unknown term." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { refreshDetails?: boolean } | null;
  try {
    const catalog = await buildTermCatalog(term, body?.refreshDetails === true);
    return NextResponse.json(catalog, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return catalogErrorResponse(error, CATALOG_BUILD_ERROR);
  }
}
