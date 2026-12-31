/** SPDX-License-Identifier: AGPL-3.0-only */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

// History is restored before the browser loads the selected term.
const subjects = new Set();
for (const file of readdirSync("data")) {
  if (!/^term-\d{6}\.json\.gz$/.test(file)) continue;
  const catalog = JSON.parse(gunzipSync(readFileSync(`data/${file}`)).toString("utf8"));
  for (const { subject } of catalog.courses) {
    if (!/^[A-Z]{2,5}$/.test(subject)) throw new Error("Invalid subject code in bundled catalog.");
    subjects.add(subject);
  }
}
if (!subjects.size) throw new Error("No bundled subjects found.");
writeFileSync("src/lib/bundled-subjects.json", JSON.stringify([...subjects].sort(), null, 2) + "\n");
