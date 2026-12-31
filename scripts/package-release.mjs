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
const version = process.argv[2] ?? JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).version;

if (typeof version !== "string" || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(version)) {
  throw new Error(`Refusing version ${JSON.stringify(version)}.`);
}

const standalone = path.join(root, ".next", "standalone");
const folderName = `term-organize-web-${version}`;
const releaseDir = path.join(root, "release");
const stage = path.join(releaseDir, folderName);
const archive = path.join(releaseDir, `${folderName}.tar.gz`);

await verifyWebNotices(standalone);
await rm(stage, { recursive: true, force: true });
await mkdir(releaseDir, { recursive: true });
// Exclude local environment files, runtime caches and stored push subscriptions.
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
for (const name of ["LICENSE", "NOTICE.md", "WEB-LICENSES.txt", "public/standard_fonts/LICENSE_FOXIT", "public/standard_fonts/LICENSE_LIBERATION"]) {
  const bytes = execFileSync("tar", ["-xOzf", archive, folderName + "/" + name], { maxBuffer: 16 * 1024 * 1024 });
  if (!bytes.equals(await readFile(path.join(standalone, name)))) {
    throw new Error(`Incorrect ${name} in archive`);
  }
}
console.log(folderName + ".tar.gz");

function runInstructions(releaseVersion) {
  return `# Term Organize ${releaseVersion}

Term Organize is unofficial and is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.
See NOTICE.md and WEB-LICENSES.txt for third-party attributions and licenses.

Next.js standalone server. The browser cannot call Banner directly, so this process proxies class search and serves the bundled catalogs from \`data/\`. It is not a static site.

Source for this website: https://github.com/AlexmChadwick/term-organize-web
Upstream app: https://github.com/AlexmChadwick/Northeastern-Term-Organize

## Run

Use Node.js 22.13 or newer. Run one server process per subscription file.

\`\`\`bash
node server.js
\`\`\`

Open http://127.0.0.1:3000. \`PORT\` changes the port (\`PORT=43123 node server.js\`).

The server needs outbound HTTPS to nubanner.neu.edu and catalog.northeastern.edu. It creates \`data/built/\` for catalogs it downloads later.

Set \`VAPID_PUBLIC_KEY\` and \`VAPID_PRIVATE_KEY\` to enable the push sender. Use \`VAPID_SUBJECT\` for the operator's contact address. Open the site after each server restart to start the sender. Each browser must subscribe to receive closed-browser alerts.
`;
}
