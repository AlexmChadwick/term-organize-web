# Term Organize course data freshness, 2026-12-31

Term Organize is an unofficial Northeastern course planner (AGPL-3.0). It is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.

This note records how the five Term Organize repositories obtain course and term data, which terms they ship, the newest snapshot timestamps, and whether a catalog update pipeline runs. Catalog files were not regenerated. The web repository has no documented generator for public catalog data, so this branch adds only this report.

Checked on 2026-12-31 against each repository default branch (`main`) and against Northeastern's public Banner class search at `https://nubanner.neu.edu/StudentRegistrationSsb`.

## Public Banner terms on 2026-12-31

`https://nubanner.neu.edu/robots.txt` returned HTTP 404. `https://www.northeastern.edu/robots.txt` lists `Crawl-delay: 10` for that host. `https://catalog.northeastern.edu/robots.txt` disallows `/class-search/` and `/course-search/` on the academic catalog host. Banner term checks used a small number of public class-search requests, with pauses between them. Northeastern Policy 700 (Acceptable Use of IT Systems and Resources) applies to university systems and prohibits irresponsible or wasteful use.

Banner `classSearch/getTerms` listed Spring 2027 first:

| Code | Banner description on 2026-12-31 |
| --- | --- |
| 202730 | Spring 2027 Semester |
| 202710 | Fall 2026 Semester (View Only) |

A name search for `2027` returned only those two terms. A name search for `Summer 2027` returned an empty list. Summer 2027 is not published in the public Banner term list. Fall 2027 is also absent.

A Spring 2027 section search (`searchResults` for term 202730, page size 1) returned `totalCount` 9032 and `termDesc` `Spring 2027 Semester`. Every bundled Spring 2027 snapshot still stores 8326 sections and the older description `Spring 2027 Semester (View Only)`.

## Shared snapshot timestamps

Decoded catalog JSON uses Unix timestamps in `generatedAt` and `sectionsUpdatedAt`.

| Term | generatedAt (UTC) | sectionsUpdatedAt (UTC) | Courses | Sections in snapshot |
| --- | --- | --- | --- | --- |
| Fall 2026 (`202710`) | 2026-10-03T04:13:16.525414Z | 2026-10-03T04:13:16.525414Z | 3103 | 8472 |
| Spring 2027 (`202730`) | 2026-10-20T06:10:36.812392Z | 2026-10-20T06:10:36.812393Z | 3076 | 8326 |

Every Spring 2027 snapshot across the five repositories decodes to the same JSON. Course details are marked loaded. Section `restrictions` are null in the bundled files.

Fall 2026 snapshots share the same `generatedAt`. The iOS and Mac Fall 2026 file still differs from the later ports: the Apple snapshot keeps 1690 instructor email values, and the web, Android, Linux, and Windows Fall 2026 snapshots keep 1522 after later email-scrub commits. Spring 2027 snapshots keep 760 instructor email values in every repository.

No repository bundles Summer 2027.

## How each repository gets course and term data

### Northeastern-Term-Organize (iPhone, iPad, Mac)

Default branch head: `c699cf3811d5537a7f979ba54026fdfe92f04cb1` (2026-12-01).

Data sources:

- Bundled LZFSE catalogs: `NEUClassSearch/Resources/Catalog/term-202710.catalog` and `term-202730.catalog`.
- Live Banner fetch in the apps (`BannerClient`, `CatalogRepository.syncTerm`) for terms that are not on disk, plus seat refresh.
- Degree requirements: live fetch from `https://catalog.northeastern.edu` when the user loads a program. Those pages are not bundled.
- Documented generator: `Tools/build-catalog-snapshot.sh`, which compiles `Tools/CatalogSnapshot/main.swift` and writes `NEUClassSearch/Resources/Catalog/term-<code>.catalog`. README says to run that script with an optional term code. Default concurrency in the snapshot tool is 6, capped at 12.

Terms present: Fall 2026 and Spring 2027.

Newest data timestamp: Spring 2027 `generatedAt` 2026-10-20T06:10:36.812392Z. Last commit that touched `term-202730.catalog`: 2026-10-20 (`6fb05c27`, instructor-email scrub). Last commit that touched `term-202710.catalog`: 2026-10-09 initial commit. `NOTICE.md` still records the Fall 2026 snapshot as generated on 2026-10-03 with `Tools/build-catalog-snapshot.sh`.

Update pipeline: the generator is a manual script. This repository has no GitHub Actions workflows and no scheduled catalog job. The apps can refresh a term from Banner on device.

### term-organize-web

Default branch head: `841e36aee7fa85c76178b488f13726e2f253a681` (merged 2026-12-29).

Data sources:

- Bundled gzip JSON: `data/term-202710.json.gz` and `data/term-202730.json.gz`.
- Live Banner fetch through Next.js route handlers, because the browser cannot call Banner (no CORS). `GET /api/banner/terms` reads the Banner term list. `POST /api/catalog/[term]` builds a full catalog for any term Banner lists and stores it under `data/built/`. `POST /api/catalog/[term]/details` fills descriptions in batches.
- Degree requirements: live fetch from `https://catalog.northeastern.edu` through `/api/catalog-site`.
- `PARITY.md` maps the Swift snapshot tool to the bundled gzip files and the on-demand catalog routes. `package.json` has no catalog generator script. `scripts/` contains only `package-release.mjs`. There is no `Tools/build-catalog-snapshot.sh` in this repository.

Terms present: Fall 2026 and Spring 2027.

Newest data timestamp: Spring 2027 `generatedAt` 2026-10-20T06:10:36.812392Z. Last commit that touched `data/term-202730.json.gz`: 2026-10-20 (`ed73f93a`, email scrub). Last commit that touched `data/term-202710.json.gz`: 2026-11-21 (`414d1de5`, email scrub). The gzip bytes differ from the Android and Windows Spring 2027 gzip files because of compression, and the decoded JSON matches.

Update pipeline: none for bundled catalogs. `.github/workflows/ci.yml` runs typecheck, lint, test, and build on push and pull request. `.github/workflows/release.yml` builds a draft release on `v*` tags. Neither workflow fetches Banner or rewrites `data/term-*.json.gz`. Latest CI on `main` succeeded on 2026-12-29 for `841e36ae`. A running site can download a newer term catalog into `data/built/` and IndexedDB. That cache is local to the server or browser and is not committed.

Because this repository has no documented catalog generator, the bundled snapshots were left unchanged.

### term-organize-android

Default branch head: `6c826c35c2989a1db2689b4da4bd142fa9cf0da3` (2026-12-29).

Data sources:

- Bundled gzip JSON: `app/src/main/assets/catalog/term-202710.json.gz` and `term-202730.json.gz`.
- Live Banner fetch (`BannerClient`) for the term list, on-demand term download into `files/catalogs/`, seat checks, and offering history.
- Degree requirements: live fetch from `https://catalog.northeastern.edu`.
- No catalog generator script. `tools/verify-banner-release.sh` checks the release Banner client composition. It does not download catalog data.

Terms present: Fall 2026 and Spring 2027.

Newest data timestamp: Spring 2027 `generatedAt` 2026-10-20T06:10:36.812392Z. Last commit that touched the Spring 2027 gzip: 2026-10-20 (`7852e090`, email scrub). Last commit that touched the Fall 2026 gzip: 2026-11-22 (`313eb525`, email scrub).

Update pipeline: none for bundled catalogs. CI and Release workflows build and test the app. Latest CI on `main` succeeded on 2026-12-29 for `6c826c35`. The app can refresh the open term from Banner.

### term-organize-linux

Default branch head: `2a903e1a76d1d99f970be30fd75a5cf73c2b1d0b` (2026-12-28).

Data sources:

- Bundled LZFSE catalogs: `data/catalog/term-202710.catalog` and `term-202730.catalog`.
- Live Banner fetch for the term list and for terms that are not cached. `TERMORGANIZE_DATA` can point at another catalog directory.
- Degree requirements: live fetch from `https://catalog.northeastern.edu`.
- The local MCP helper reads bundled catalogs and does not download a catalog.
- No catalog generator script in this repository.

Terms present: Fall 2026 and Spring 2027.

Newest data timestamp: Spring 2027 `generatedAt` 2026-10-20T06:10:36.812392Z. Last commit that touched `term-202730.catalog`: 2026-10-20 (`1546eb62`). Last commit that touched `term-202710.catalog`: 2026-11-22 (`9586a204`, email scrub). The Linux Spring 2027 `.catalog` file is byte-identical to the Apple and Windows Spring 2027 `.catalog` files.

Update pipeline: none for bundled catalogs. CI, a GTK accessibility audit workflow, and Release run on this repository. Latest CI on `main` succeeded on 2026-12-28 for `2a903e1a`. The app can download a missing term from Banner.

### term-organize-windows

Default branch head: `05991446c84aa18a180ed00f4ebe94de75740b74` (2026-12-28).

Data sources:

- Bundled catalogs: `src/TermOrganize.Core/Catalog/term-202710.json.gz`, `term-202710.catalog`, `term-202730.json.gz`, and `term-202730.catalog`. README and `NOTICE.md` say the app loads gzip first. `NOTICE.md` says `term-202730.catalog` is a test fixture and is not copied into the app.
- Live Banner fetch for terms, sections, and seat checks (`TermCatalogCache.DownloadAsync`).
- Degree requirements: live fetch from `https://catalog.northeastern.edu`.
- No catalog generator script. Windows CI includes a live Banner self-test of the built app. That self-test does not rewrite bundled catalogs.

Terms present: Fall 2026 and Spring 2027.

Newest data timestamp: Spring 2027 `generatedAt` 2026-10-20T06:10:36.812392Z. Last commit that touched `term-202730.json.gz`: 2026-10-20 (`ba71f1ee`, email scrub). Last commit that touched `term-202710.json.gz`: 2026-11-20 (`dd57bcad`). The Windows Spring 2027 `.catalog` matches the Apple and Linux Spring 2027 catalogs. The Windows Fall 2026 `.catalog` matches the Linux Fall 2026 catalog.

Update pipeline: none for bundled catalogs. The Windows workflow, Release workflow, and smoke workflow build and test the app. Latest Windows workflow on `main` succeeded on 2026-12-28 for `05991446`.

## Currentness summary

Spring 2027 class data is present in every repository, and it is the newest bundled term. The snapshots are not current with Banner on 2026-12-31:

- Snapshot description is still `Spring 2027 Semester (View Only)`. Banner now returns `Spring 2027 Semester`.
- Snapshot section count is 8326. Banner `totalCount` for term 202730 is 9032.
- Snapshot `generatedAt` is 2026-10-20T06:10:36.812392Z.

Summer 2027 is unpublished in Banner, and no repository ships it.

Seat counts, waitlists, and section inventory can keep changing after a snapshot. Offline use depends on these bundled files until a person regenerates them or the app downloads the term again.

## Human decisions

1. Whether to refresh Spring 2027 snapshots in all five repositories now that Banner lists 9032 sections and no longer marks the term View Only.
2. Whether to add a documented web catalog generator, or to convert output from the Apple `Tools/build-catalog-snapshot.sh` into each port's bundled format. Until a web generator is documented, this repository should keep shipping the existing gzip files.
3. Whether to bundle Summer 2027 after Banner publishes that term.
4. Whether to bring the Apple Fall 2026 snapshot in line with the later email-scrubbed Fall 2026 files in the ports.
5. Whether `NOTICE.md` files that still describe only the 2026-10-03 Fall snapshot should also record the Spring 2027 snapshot date.

No catalog data was hand-edited. `NOTICE.md` in this repository was left unchanged.
