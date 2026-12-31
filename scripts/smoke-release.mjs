/** SPDX-License-Identifier: AGPL-3.0-only */

// Exercise the unpacked archive away from the checkout and its node_modules.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { verifyWebNotices } from "./web-notices.mjs";

const { version } = JSON.parse(await readFile("package.json", "utf8"));
const name = `term-organize-web-${process.argv[2] || version}`;
const temp = await mkdtemp(path.join(tmpdir(), "term-organize-"));
const cwd = path.join(temp, name);
const port = process.env.SMOKE_PORT || "43129";
const origin = `http://127.0.0.1:${port}`;

async function get(resource) {
  const response = await fetch(origin + resource, { signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200, resource);
  return response;
}

let server;
try {
  execFileSync("tar", ["-xzf", `release/${name}.tar.gz`, "-C", temp]);
  const files = await readdir(cwd, { recursive: true });
  for (const file of files) {
    assert.doesNotMatch(file, /(^|[/\\])(?:\.env(?:\..*)?|push-subscriptions\.json|data[/\\]built|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i);
  }
  for (const directory of [".next/standalone", cwd]) {
    await verifyWebNotices(directory);
  }
  server = spawn(process.execPath, ["server.js"], {
    cwd,
    env: { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: port, NEXT_TELEMETRY_DISABLED: "1" },
    stdio: "inherit",
  });
  for (let attempt = 0; ; attempt++) {
    assert.equal(server.exitCode, null, "Server stopped during startup");
    try {
      const home = await get("/");
      assert.match(await home.text(), /<meta name="description" content="Unofficial Northeastern course search, schedule builder and degree planner\."/);
      break;
    } catch (error) {
      if (attempt >= 60 || error.cause?.code !== "ECONNREFUSED") throw error;
      await wait(500);
    }
  }
  const privacy = await get("/privacy");
  assert.equal(privacy.headers.get("referrer-policy"), "no-referrer");
  const html = await privacy.text();
  assert.match(html, /Course codes from your plans are sent to this server for public catalog lookups/);
  assert.match(html, /by course code, with no user identifier/);
  assert.doesNotMatch(html, /no student (personal )?data leaves the browser/i);
  assert.match(html, /Term Organize is unofficial.+Northeastern University or Sandbox/);
  const stylesheet = html.match(/href="(\/_next\/static\/css\/[^"]+\.css)"/)?.[1];
  assert.ok(stylesheet, "Missing stylesheet");
  for (const resource of [stylesheet, "/sw.js", "/pdf.worker.min.mjs"]) {
    assert.ok((await (await get(resource)).arrayBuffer()).byteLength, resource);
  }
  assert.ok((await (await get("/legal")).text()).includes(version));
  assert.equal((await (await get("/api/push/vapid")).json()).configured, false);
  for (const term of ["202710", "202730"]) {
    const catalog = await (await get(`/api/catalog/${term}`)).json();
    assert.equal(catalog.term.code, term);
    assert.ok(catalog.courses.length && catalog.sections.length);
  }
  console.log(`Passed standalone smoke for ${name}`);
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
  await rm(temp, { recursive: true, force: true });
}
