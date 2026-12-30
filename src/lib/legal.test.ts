/** SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { webLicenses } from "../../scripts/web-notices.mjs";
import { SOURCE_OFFER, SOURCE_URL } from "./legal";

it("lists each locked Web dependency and packages its license", async () => {
  const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
  const { packages } = JSON.parse(await readFile("package-lock.json", "utf8"));
  const notice = await readFile("NOTICE.md", "utf8");
  const inventory = notice.split("## Upstream Apple app notice")[0];
  const licenses = await webLicenses(".next/standalone");
  expect(inventory).toContain(SOURCE_URL);
  expect(SOURCE_OFFER).toContain(SOURCE_URL);
  expect(inventory.match(/^\| `/gm)).toHaveLength(Object.keys(dependencies).length);
  for (const name of Object.keys(dependencies)) {
    const { version, license } = packages[`node_modules/${name}`];
    expect(inventory).toContain(`| \`${name}\` | ${version} | ${license}`);
    expect(licenses).toContain(`${name}@${version} (${license})`);
  }
  for (const notice of [
    "2026 Lucide Icons and Contributors", "2013-present Cole Bemis", "2019 Andrew Dillon",
    "Apache License", "Mozilla Public License Version 2.0", "SIL OPEN FONT LICENSE",
  ]) expect(licenses).toContain(notice);
});
