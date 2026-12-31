/** SPDX-License-Identifier: AGPL-3.0-only */

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Next uses absolute source names both as manifest keys and as module references.
// Keep those names consistent without shipping the build machine's directory.
export async function stripBuildPaths(directory) {
  const root = process.cwd();
  const roots = new Set([JSON.stringify(root).slice(1, -1), root.replaceAll("\\", "/"), pathToFileURL(root).pathname]);
  async function visit(folder) {
    for (const file of await readdir(folder, { withFileTypes: true })) {
      const name = path.join(folder, file.name);
      if (file.isDirectory()) {
        if (!["node_modules", "cache", "data", "public"].includes(file.name)) await visit(name);
      } else if (file.isFile() && /\.(?:js|mjs|json)$/.test(file.name)) {
        const original = await readFile(name, "utf8");
        let text = original;
        for (const prefix of roots) {
          if (prefix.length > 1) text = text.replaceAll(prefix, "/app");
        }
        if (text !== original) await writeFile(name, text);
      }
    }
  }
  await visit(directory);
}
