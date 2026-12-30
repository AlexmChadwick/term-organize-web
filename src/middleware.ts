/** SPDX-License-Identifier: AGPL-3.0-only */

import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  // Render direct visits without query data in the server's router tree.
  // The browser reads the original URL before Next initializes history.
  if (request.nextUrl.search && !request.headers.has("rsc")) {
    const url = request.nextUrl.clone();
    url.search = "";
    return NextResponse.rewrite(url);
  }
  return NextResponse.next();
}

export const config = { matcher: "/search" };
