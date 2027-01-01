import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const cache = new Map<string, { at: number; html: string }>();

// Catalog editions and programs are identified by path alone.
function catalogPage(value: string, base?: URL): URL | null {
  const url = URL.parse(value, base);
  if (!url || url.protocol !== "https:" || url.host !== "catalog.northeastern.edu" || url.username || url.password) return null;
  url.search = "";
  url.hash = "";
  return url;
}

async function fetchPage(page: URL): Promise<Response> {
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(page, { headers: { Accept: "text/html" }, cache: "no-store", redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    const next = location && catalogPage(location, page);
    if (!next || redirects >= 3) throw new Error("Could not follow catalog redirect.");
    page = next;
  }
}

// The degree parser reads the markup with response.text(), including on cache hits.
function catalogText(html: string, cached = false) {
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
  if (cached) headers.set("X-Cache", "hit");
  return new NextResponse(html, { headers });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const target = catalogPage(params.get("url") ?? "");
  if (!target) return NextResponse.json({ error: "Only catalog.northeastern.edu can be fetched." }, { status: 400 });
  const hit = cache.get(target.href);
  const week = 7 * 24 * 3600 * 1000;
  if (hit && params.get("retry") !== "1" && Date.now() - hit.at < week) {
    return catalogText(hit.html, true);
  }
  try {
    const res = await fetchPage(target);
    if (!res.ok) return NextResponse.json({ error: `Catalog site returned HTTP ${res.status}.` }, { status: 502 });
    const html = await res.text();
    if (html.trim()) cache.set(target.href, { at: Date.now(), html });
    return catalogText(html);
  } catch {
    return NextResponse.json({ error: "Couldn't reach the academic catalog." }, { status: 502 });
  }
}
