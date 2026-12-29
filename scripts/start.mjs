/** SPDX-License-Identifier: AGPL-3.0-only */

// Keep npm start local unless the host explicitly requests another bind address.
process.env.HOSTNAME = process.env.HOST || "127.0.0.1";
process.env.PORT ||= "43123";
await import("../.next/standalone/server.js");
