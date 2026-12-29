/** Count each initial JS chunk once, including the shared app layout. */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const { pages } = JSON.parse(readFileSync(".next/app-build-manifest.json", "utf8"));
const budgets = { search: 160_000, schedule: 180_000, degree: 190_000 };
const sizes = new Map();

function scripts(page) {
  const files = pages[page]?.filter((file) => file.endsWith(".js"));
  if (!files?.length) throw new Error(`No client scripts for ${page}. Check the Next.js build manifest.`);
  return files;
}

for (const [route, budget] of Object.entries(budgets)) {
  const files = new Set([...scripts("/layout"), ...scripts(`/${route}/page`)]);
  let bytes = 0;
  for (const file of files) {
    if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(`.next/${file}`)).length);
    bytes += sizes.get(file);
  }
  console.log(`/${route} initial JS uses ${bytes} of ${budget} gzip bytes`);
  if (bytes > budget) process.exitCode = 1;
}
