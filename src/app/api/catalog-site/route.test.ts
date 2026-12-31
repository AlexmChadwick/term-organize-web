import { afterEach, describe, expect, it, vi } from "vitest";
import { programsFromIndex } from "@/lib/degree/catalog-parser";
import { GET } from "./route";

function catalogRequest(path: string) {
  const url = new URL("http://localhost/api/catalog-site");
  url.searchParams.set("url", `https://catalog.northeastern.edu${path}`);
  return new Request(url, { headers: { "X-Local-Only": "test" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("academic catalog text", () => {
  it("preserves the markup for program parsing and serves both responses as plain text", async () => {
    const markup = '<a href="/undergraduate/sample/">Arts &amp; Sciences, BS</a>';
    const upstream = vi.fn().mockResolvedValue(new Response(markup, { headers: { "Content-Type": "text/html" } }));
    vi.stubGlobal("fetch", upstream);

    for (const cached of [false, true]) {
      const response = await GET(catalogRequest("/azindex/?view=local#programs"));
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("X-Cache")).toBe(cached ? "hit" : null);
      const text = await response.text();
      expect(text).toBe(markup);
      expect(programsFromIndex(text)).toEqual([{ path: "undergraduate/sample/", title: "Arts & Sciences, BS" }]);
    }

    expect(upstream).toHaveBeenCalledTimes(1);
    const [target, init] = upstream.mock.calls[0]!;
    expect(target.href).toBe("https://catalog.northeastern.edu/azindex/");
    expect(init.headers).toEqual({ Accept: "text/html" });
    expect(init.redirect).toBe("manual");
  });

  it("reuses program pages by edition and path only within the one-week cache window", async () => {
    const upstream = vi.fn(async () => new Response("Example program"));
    vi.stubGlobal("fetch", upstream);
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    const program = "/archive/2022-2023/undergraduate/example/";
    const week = 7 * 24 * 60 * 60 * 1000;
    try {
      await GET(catalogRequest(program));
      now.mockReturnValue(week - 1);
      expect((await GET(catalogRequest(program))).headers.get("X-Cache")).toBe("hit");
      await GET(catalogRequest("/undergraduate/example/"));
      await GET(catalogRequest("/archive/2022-2023/undergraduate/other/"));
      expect(upstream).toHaveBeenCalledTimes(3);
      now.mockReturnValue(week);
      expect((await GET(catalogRequest(program))).headers.get("X-Cache")).toBeNull();
      expect(upstream).toHaveBeenCalledTimes(4);
    } finally {
      now.mockRestore();
    }
  });

  it("follows catalog path changes without forwarding query strings", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(Response.redirect("https://catalog.northeastern.edu/graduate/?format=web"))
      .mockResolvedValueOnce(new Response("Graduate programs"));
    vi.stubGlobal("fetch", upstream);
    const response = await GET(catalogRequest("/graduate"));
    expect(await response.text()).toBe("Graduate programs");
    expect(upstream.mock.calls[1]![0].href).toBe("https://catalog.northeastern.edu/graduate/");
  });

  it("stops before contacting another site", async () => {
    const upstream = vi.fn().mockResolvedValue(Response.redirect("https://example.org/"));
    vi.stubGlobal("fetch", upstream);
    const response = await GET(catalogRequest("/archive/"));
    expect(response.status).toBe(502);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("limits the number of catalog redirects", async () => {
    const upstream = vi.fn(async () => new Response(null, { status: 301, headers: { Location: "/old/" } }));
    vi.stubGlobal("fetch", upstream);
    const response = await GET(catalogRequest("/old/"));
    expect(response.status).toBe(502);
    expect(upstream).toHaveBeenCalledTimes(4);
  });
});
