/** SPDX-License-Identifier: AGPL-3.0-only */

import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

// Some npm packages omit their project's license file.
function projectLicense(name) {
  if (name === "server-only" || name === "client-only") return "node_modules/react/LICENSE";
  if (name.startsWith("@next/")) return "node_modules/next/license.md";
  if (name.startsWith("@napi-rs/canvas-")) return "node_modules/@napi-rs/canvas/LICENSE";
  if (name === "http_ece" || name === "react-remove-scroll-bar") return `notices/${name}.txt`;
  if (name.startsWith("@img/sharp-libvips-")) return "notices/LGPL-3.0.txt";
}

/** Include browser bundles as well as packages traced into the standalone server. */
export async function webLicenses(standalone) {
  const { packages } = JSON.parse(await readFile("package-lock.json", "utf8"));
  const texts = new Map();
  async function include(label, file) {
    const text = (await readFile(file, "utf8")).trimEnd();
    if (!text) throw new Error(`Empty license file for ${label}`);
    if (!texts.has(text)) texts.set(text, []);
    texts.get(text).push(label);
  }

  for (const [directory, entry] of Object.entries(packages)) {
    if (!directory) continue;
    const manifest = path.join(directory, "package.json");
    if ((entry.dev || entry.devOptional) && directory !== "node_modules/tailwindcss" &&
        !existsSync(path.join(standalone, manifest))) continue;
    if (entry.optional && !existsSync(manifest)) continue;
    const { name, version } = JSON.parse(await readFile(manifest, "utf8"));
    if (entry.version !== version) throw new Error(`Run npm ci to install ${name} ${entry.version}`);
    const label = `${name}@${version} (${entry.license})`;
    const files = (await readdir(directory)).filter((file) => /^(licen[cs]e|copying|notice|ThirdPartyNoticeText)(\.|$)/i.test(file));
    if (name.startsWith("@img/sharp-libvips-")) {
      await include(label, path.join(directory, "README.md"));
      await include(label, path.join(directory, "versions.json"));
    }
    if (files.length) {
      for (const file of files) await include(label, path.join(directory, file));
    } else {
      const fallback = projectLicense(name);
      if (!fallback) throw new Error(`Missing license text for ${label}`);
      await include(label, fallback);
    }
  }

  const compiled = "node_modules/next/dist/compiled";
  for (const file of (await readdir(compiled, { recursive: true })).sort()) {
    if (/^license(\.|$)/i.test(path.basename(file))) await include(`Next.js / ${path.dirname(file)}`, path.join(compiled, file));
  }
  await include("web-push", "notices/MPL-2.0.txt");
  await include("Geist and Geist Mono", "notices/Geist-OFL.txt");
  await include("pako / zlib", "notices/pako-zlib.txt");
  await include("libvips / LGPL companion license", "notices/GPL-3.0.txt");

  return [...texts].map(([text, labels]) => `${labels.join("\n")}\n\n${text}\n`).join("\n----------------------------------------\n\n");
}
