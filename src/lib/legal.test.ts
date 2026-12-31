/** SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { verifyWebNotices, webLicenses } from "../../scripts/web-notices.mjs";
import { PRIVACY_NOTICE, UNOFFICIAL_NOTICE, SOURCE_OFFER, SOURCE_URL } from "./legal";

it("lists each locked Web dependency and packages its license", async () => {
  const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
  const { packages } = JSON.parse(await readFile("package-lock.json", "utf8"));
  const notice = await readFile("NOTICE.md", "utf8");
  const inventory = notice.split("## Upstream Apple app notice")[0];
  const licenses = await webLicenses(".next/standalone");
  expect(SOURCE_URL).toBe("https://github.com/AlexmChadwick/term-organize-web");
  expect(inventory).toContain(SOURCE_URL);
  expect(SOURCE_OFFER).toContain(SOURCE_URL);
  expect(inventory.match(/^\| `/gm)).toHaveLength(Object.keys(dependencies).length);
  for (const name of Object.keys(dependencies)) {
    const { version, license } = packages[`node_modules/${name}`];
    expect(inventory).toContain(`| \`${name}\` | ${version} | ${license}`);
    expect(licenses).toContain(`${name}@${version} (${license})`);
  }
  for (const file of ["notices/Geist-OFL.txt", "public/standard_fonts/LICENSE_FOXIT", "public/standard_fonts/LICENSE_LIBERATION"]) {
    expect(licenses).toContain((await readFile(file, "utf8")).trimEnd());
  }
  for (const file of ["next/license.md", "react/LICENSE", "react-dom/LICENSE"]) {
    expect(licenses).toContain((await readFile(path.join("node_modules", file), "utf8")).trimEnd());
  }
  for (const notice of [
    "2026 Lucide Icons and Contributors", "2013-present Cole Bemis", "2019 Andrew Dillon",
    "Apache License", "Mozilla Public License Version 2.0", "SIL OPEN FONT LICENSE",
  ]) expect(licenses).toContain(notice);
});

it("checks the actual server trace, including nested packages outside the direct inventory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "web-notices-"));
  try {
    const typescript = JSON.parse(await readFile("node_modules/typescript/package.json", "utf8"));
    const directory = path.join(root, "node_modules/typescript");
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, "package.json");
    await writeFile(file, JSON.stringify(typescript));
    expect(await webLicenses(root)).toContain(`typescript@${typescript.version} (Apache-2.0)`);
    await writeFile(file, JSON.stringify({ ...typescript, version: "0.0.0" }));
    await expect(webLicenses(root)).rejects.toThrow(/typescript@0.0.0/);
    await writeFile(file, JSON.stringify(typescript));
    const nested = path.join(directory, "node_modules/@fixture/extra");
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, "package.json"), JSON.stringify({ name: "@fixture/extra", version: "1.0.0" }));
    await expect(webLicenses(root)).rejects.toThrow(/@fixture\/extra/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects an output with a missing inventory or a missing Geist license", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "web-output-"));
  try {
    await expect(verifyWebNotices(root)).rejects.toThrow(/WEB-LICENSES.txt/);
    const licenses = await webLicenses(root);
    const geist = (await readFile("notices/Geist-OFL.txt", "utf8")).trimEnd();
    await writeFile(path.join(root, "WEB-LICENSES.txt"), licenses.replace(geist, ""));
    await expect(verifyWebNotices(root)).rejects.toThrow(/WEB-LICENSES.txt does not match/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("privacy notice", () => {
  it("names what stays on the device and what the server receives", () => {
    expect(PRIVACY_NOTICE).toContain("stay on this device");
    expect(PRIVACY_NOTICE).toContain("Course codes from your plans are sent to this server");
    expect(PRIVACY_NOTICE).toContain("Choosing a program sends its catalog page URL to this server");
    expect(PRIVACY_NOTICE).toContain("program path");
    expect(PRIVACY_NOTICE).toContain("archived edition");
    expect(PRIVACY_NOTICE).toContain("in memory");
    expect(PRIVACY_NOTICE).toContain("one week");
    expect(PRIVACY_NOTICE).toContain("push subscription");
  });

  it("keeps the unofficial disclaimer", () => {
    expect(UNOFFICIAL_NOTICE).toContain("unofficial");
    expect(UNOFFICIAL_NOTICE).toContain("Northeastern University or Sandbox");
  });
});

it("strips the build directory from generated manifests and PDF chunks", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "web-package-"));
  try {
    const { stripBuildPaths } = await import("../../scripts/standalone-paths.mjs");
    const chunk = path.join(root, "chunk.js");
    const manifest = path.join(root, "manifest.json");
    await writeFile(chunk, `createRequire("file://${process.cwd()}/pdf.mjs")`);
    await writeFile(manifest, JSON.stringify({ module: process.cwd() + "/layout.tsx" }));
    await stripBuildPaths(root);
    expect(await readFile(chunk, "utf8")).toBe('createRequire("file:///app/pdf.mjs")');
    expect(JSON.parse(await readFile(manifest, "utf8"))).toEqual({ module: "/app/layout.tsx" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
