import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Route handlers proxy Banner (no CORS) and read catalogs from disk, so the
  // release build is a Node server rather than a static export.
  output: "standalone",
  outputFileTracingExcludes: { "/*": ["./data/built/**", "./release/**", "./.env*"] },
  // A pasted link can include private query text before the browser cleans it.
  logging: { incomingRequests: false },
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] }];
  },
  // web-push talks to push services with Node's http stack. Keep it out of the bundle.
  serverExternalPackages: ["web-push"],
};

export default nextConfig;
