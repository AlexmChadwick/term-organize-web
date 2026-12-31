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

// Discover packages from the files that Next actually copied, including nested
// node_modules. An unknown package must not silently fall outside the lockfile loop.
async function tracedPackages(standalone) {
  const modules = path.join(standalone, "node_modules");
  const directories = new Set();
  if (!existsSync(modules)) return directories;
  for (const file of await readdir(modules, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    const parts = path.relative(standalone, file.parentPath).split(path.sep);
    const start = parts.lastIndexOf("node_modules") + 1;
    const end = start + (parts[start]?.startsWith("@") ? 2 : 1);
    if (end <= parts.length) directories.add(parts.slice(0, end).join("/"));
  }
  return directories;
}

/** Include browser bundles as well as packages traced into the standalone server. */
export async function webLicenses(standalone) {
  const { packages } = JSON.parse(await readFile("package-lock.json", "utf8"));
  const traced = await tracedPackages(standalone);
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
    if (!traced.has(directory)) {
      if ((entry.dev || entry.devOptional) && directory !== "node_modules/tailwindcss") continue;
      if (entry.optional && !existsSync(manifest)) continue;
    }
    const { name, version } = JSON.parse(await readFile(manifest, "utf8"));
    if (entry.version !== version) throw new Error(`Run npm ci to install ${name} ${entry.version}`);
    if (traced.delete(directory)) {
      const shipped = JSON.parse(await readFile(path.join(standalone, manifest), "utf8"));
      if (shipped.name !== name || shipped.version !== version) {
        throw new Error(`Unexpected server package ${shipped.name}@${shipped.version} in ${directory}`);
      }
    }
    const label = `${name}@${version} (${entry.license})`;
    const files = (await readdir(directory)).sort().filter((file) => /^(licen[cs]e|copying|notice|ThirdPartyNoticeText)(\.|$)/i.test(file));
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

  if (traced.size) throw new Error(`No locked license for ${[...traced].join(", ")}`);

  const compiled = "node_modules/next/dist/compiled";
  for (const file of (await readdir(compiled, { recursive: true })).sort()) {
    if (/^license(\.|$)/i.test(path.basename(file))) await include(`Next.js / ${path.dirname(file)}`, path.join(compiled, file));
  }
  await include("web-push", "notices/MPL-2.0.txt");
  await include("Geist and Geist Mono", "notices/Geist-OFL.txt");
  await include("Foxit PDF fonts", "node_modules/pdfjs-dist/standard_fonts/LICENSE_FOXIT");
  await include("Liberation PDF fonts", "node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION");
  await include("pako / zlib", "notices/pako-zlib.txt");
  await include("libvips / LGPL companion license", "notices/GPL-3.0.txt");

  return [...texts].map(([text, labels]) => `${labels.join("\n")}\n\n${text}\n`).join("\n----------------------------------------\n\n");
}

/** Check both the readable inventory and the full license texts in a built output. */
export async function verifyWebNotices(directory) {
  const shipped = await readFile(path.join(directory, "WEB-LICENSES.txt"), "utf8");
  if (shipped !== await webLicenses(directory)) {
    throw new Error(`WEB-LICENSES.txt does not match the dependencies shipped in ${directory}`);
  }
  for (const file of ["LICENSE", "NOTICE.md", "public/standard_fonts/LICENSE_FOXIT", "public/standard_fonts/LICENSE_LIBERATION"]) {
    if (!(await readFile(path.join(directory, file))).equals(await readFile(file))) {
      throw new Error(`Incorrect ${file} in ${directory}`);
    }
  }
  const worker = await readFile(path.join(directory, "public/pdf.worker.min.mjs"));
  if (!worker.equals(await readFile("node_modules/pdfjs-dist/build/pdf.worker.min.mjs"))) {
    throw new Error(`The PDF worker or its license differs from pdfjs-dist in ${directory}`);
  }
}
