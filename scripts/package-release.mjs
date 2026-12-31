/**
 * Assemble the self-hosted Next.js standalone archive.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { verifyWebNotices } from "./web-notices.mjs";

const root = process.cwd();
const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
const version = process.argv[2] ?? manifest.version;

if (typeof version !== "string" || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(version)) {
  throw new Error(`Refusing version ${JSON.stringify(version)}.`);
}

if (manifest.version !== lock.version || manifest.version !== lock.packages[""].version ||
    (version !== manifest.version && !version.startsWith(manifest.version + "-"))) {
  throw new Error("Release version must match package.json and package-lock.json.");
}

const standalone = path.join(root, ".next", "standalone");
const built = JSON.parse(await readFile(path.join(standalone, "package.json"), "utf8"));
if (built.version !== manifest.version) throw new Error("Rebuild before packaging this version.");
await verifyWebNotices(standalone);
const folderName = `term-organize-web-${version}`;
const releaseDir = path.join(root, "release");
const stage = path.join(releaseDir, folderName);
const archive = path.join(releaseDir, `${folderName}.tar.gz`);

await rm(stage, { recursive: true, force: true });
await mkdir(releaseDir, { recursive: true });
// Never archive the runtime data directory or environment files from a local run.
for (const name of ["server.js", "package.json", ".next", "node_modules", "public", "LICENSE", "NOTICE.md", "WEB-LICENSES.txt"]) {
  await cp(path.join(standalone, name), path.join(stage, name), {
    recursive: true,
    filter: (source) => source !== path.join(standalone, ".next", "cache"),
  });
}

const dataDir = path.join(stage, "data");
await mkdir(dataDir, { recursive: true });
const bundled = (await readdir(path.join(root, "data"))).filter((name) => /^term-\d{6}\.json\.gz$/.test(name));
if (bundled.length === 0) throw new Error("No bundled catalogs in data/.");
for (const name of bundled) {
  await cp(path.join(root, "data", name), path.join(dataDir, name));
}

await writeFile(path.join(stage, "RUN.md"), runInstructions(version), "utf8");
await rm(archive, { force: true });
execFileSync("tar", ["-czf", archive, "-C", releaseDir, folderName], { stdio: "inherit" });
console.log(archive);

function runInstructions(releaseVersion) {
  return `# Term Organize ${releaseVersion}

Term Organize is unofficial and is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.

See \`NOTICE.md\` and \`WEB-LICENSES.txt\` for third-party attributions and license texts.

The Next.js server proxies public class searches and serves the bundled catalogs from \`data/\`. Read the privacy notice at /privacy and the license at /license.

- [Web source](https://github.com/AlexmChadwick/term-organize-web)
- [Upstream app](https://github.com/AlexmChadwick/Northeastern-Term-Organize)

## Run

Install Node.js 22.13 or newer. From the unpacked directory on Linux, run

\`\`\`bash
HOSTNAME=127.0.0.1 PORT=3000 node server.js
\`\`\`

Open http://127.0.0.1:3000. Set HOSTNAME and PORT for your host. Use HTTPS for remote browsers.

The server needs outbound HTTPS to nubanner.neu.edu and catalog.northeastern.edu. Allow one long-running process to write to a private, persistent \`data/built/\` directory for catalogs, cached course lookup results and optional subscriptions. Keep that directory out of the web root.

Closed-browser seat alerts require \`VAPID_PUBLIC_KEY\` and \`VAPID_PRIVATE_KEY\` at runtime. Set \`VAPID_SUBJECT\` to a contact URI for the host. Open the planner after each server restart to start the sender. Each browser must subscribe and can cover up to 40 watched sections across all terms.
`;
}
