/** SPDX-License-Identifier: AGPL-3.0-only */

import { access, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripBuildPaths } from "./standalone-paths.mjs";
import { webLicenses } from "./web-notices.mjs";

// Next traces the server. Its public assets and disk catalogs need to travel with it.
const target = ".next/standalone";
await access(path.join(target, "server.js"));

// Next also copies build environment files into the generated output.
for (const name of await readdir(target)) {
  if (name === ".env" || name.startsWith(".env.")) await rm(path.join(target, name));
}
await stripBuildPaths(".next/static");
await mkdir(path.join(target, "data"), { recursive: true });
const snapshots = (await readdir("data")).filter((name) => /^term-\d{6}\.json\.gz$/.test(name));
if (!snapshots.length) throw new Error("No bundled catalogs in data/.");
for (const file of [".next/static", "public", "LICENSE", "NOTICE.md", ...snapshots.map((name) => path.join("data", name))]) {
  await cp(file, path.join(target, file), { recursive: true });
}
await writeFile(path.join(target, "WEB-LICENSES.txt"), await webLicenses(target), "utf8");
await stripBuildPaths(target);
