import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Route handlers proxy Banner (no CORS) and read catalogs from disk, so the
  // release build is a Node server rather than a static export.
  output: "standalone",
  // A pasted link can include private query text before the browser cleans it.
  logging: { incomingRequests: false },
  // The server creates this directory at runtime. It can include private push records.
  outputFileTracingExcludes: { "/*": ["./data/built/**"] },
  // web-push talks to push services with Node's http stack. Keep it out of the bundle.
  serverExternalPackages: ["web-push"],
  async headers() {
    // Worker scripts have their own policy. The schedule worker is a Next chunk.
    const workerPolicy = [
      "default-src 'none'",
      process.env.NODE_ENV === "development" ? "script-src 'self' 'unsafe-eval'" : "script-src 'self'",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; ");
    return [
      { source: "/:path*", headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ] },
      {
        source: "/api/:path*",
        headers: [{
          key: "Content-Security-Policy",
          value: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
        }],
      },
      ...["/sw.js", "/pdf.worker.min.mjs", "/_next/static/chunks/:path*"].map((source) => ({
        source,
        headers: [{ key: "Content-Security-Policy", value: workerPolicy }],
      })),
    ];
  },
};

export default nextConfig;
