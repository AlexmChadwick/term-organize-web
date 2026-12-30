/** SPDX-License-Identifier: AGPL-3.0-only */

import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const development = process.env.NODE_ENV === "development";
  const policy = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "script-src-attr 'none'",
    // The calendar positions meetings with inline styles. Radix also inserts styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "worker-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  // Next reads the request policy when it renders framework scripts. The root
  // layout needs the same nonce for the scripts that run before hydration.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  headers.set("x-nonce", nonce);
  // The browser reads a pasted search before hydration. Keep query text
  // out of the server's router tree while still forwarding the nonce.
  const url = request.nextUrl.clone();
  const cleanSearch = url.pathname === "/search" && url.search && !request.headers.has("rsc");
  if (cleanSearch) url.search = "";
  const options = { request: { headers } };
  const response = cleanSearch ? NextResponse.rewrite(url, options) : NextResponse.next(options);
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: "/((?!api(?:/|$)|_next/static/chunks/|_next/image$|favicon\\.ico$|sw\\.js$|pdf\\.worker\\.min\\.mjs$).*)",
};
