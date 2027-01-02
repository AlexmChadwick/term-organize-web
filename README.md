# Term Organize

A browser version of [Term Organize](https://github.com/AlexmChadwick/Northeastern-Term-Organize), an unofficial Northeastern course search, schedule builder, and degree planner.

**Term Organize is unofficial. It is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.**

This repository does not include a hosted site. Run it locally.

Course titles, descriptions, seats, and instructor names come from Northeastern’s public class search at <https://nubanner.neu.edu/StudentRegistrationSsb>. Program text comes from the public academic catalog at <https://catalog.northeastern.edu>. That material is © Northeastern University and is not covered by this project’s license. Fall 2026 and Spring 2027 ship in this repo as `data/term-202710.json.gz` and `data/term-202730.json.gz`.

## Platforms

- macOS and iOS (Swift reference): [Northeastern-Term-Organize](https://github.com/AlexmChadwick/Northeastern-Term-Organize)
- Web (this repository)
- Android: [term-organize-android](https://github.com/AlexmChadwick/term-organize-android)
- Linux: [term-organize-linux](https://github.com/AlexmChadwick/term-organize-linux)
- Windows: [term-organize-windows](https://github.com/AlexmChadwick/term-organize-windows)

## Run locally

Node.js 22.13 or newer (see `engines` in `package.json`) and npm.

```bash
npm ci
npm run dev
```

Open <http://127.0.0.1:43123>.

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm start
```

`npm start` serves the production build on the same port. Next.js prints a warning because `next.config.ts` sets `output: "standalone"`. The server still answers. CI runs `npm ci`, `typecheck`, `lint`, `test`, and `build` (see `.github/workflows/ci.yml`).

`npm run e2e` drives the flows in Chromium at desktop and phone sizes. It starts `npm run dev` when nothing is already listening on port 43123. Pull request CI runs the suite against the production build with `PLAYWRIGHT_STANDALONE=1`. To run locally, install Chromium once and start the tests.

```bash
npx playwright install chromium
npm run e2e
```

### Serving the planner

Next.js renders each page with a [fresh script nonce](https://nextjs.org/docs/15/app/guides/content-security-policy). If you use a reverse proxy, preserve the Content-Security-Policy header and avoid sharing cached HTML between requests. Static assets can still be cached.

Pages and [workers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy#csp_in_workers) restrict network connections to this server. Inline styles support the calendar and dialogs. Only the development bundler needs script evaluation. The academic catalog proxy requests paths on the catalog site and returns markup as plain text for the degree parser.

## What it does

Search, a week schedule, a degree plan, free rooms, professor calendars, and seat alerts. The header picks the term. Fall 2026 and Spring 2027 are already on disk. Any other term Banner lists is downloaded the first time you open it, with that term’s course descriptions, then cached in this browser (IndexedDB).

### Seats and waitlists

The seat line reads **Full** or **N of M open**. A section with people waiting is treated as having no seats a student can take, so it reads Full, or `0 of M open` when Banner still reports leftover seats. The waitlist size is added only when the section has a waitlist: `Waitlist 7/10` when a capacity is reported, or `Waitlist 7` when people are waiting and no capacity was reported. Sections with no waitlist do not show one.

Search totals, the open-seats filter, and “Hide full sections” use that same rule. On a schedule you can ask for any section, “Waitlist is fine”, or “Open seats only”.

### Search

Search by course code, title, instructor, or CRN. Shorthand such as `fundies`, `linalg`, and `orgo` is expanded, and a small typo still matches a longer title word. Filters: All, Undergrad, or Grad (undergrad is a course number below 5000, grad is 5000 and up), plus subject, campus, level, in person or online, open seats, honors, no prerequisites, no corequisites, NUpath, meeting days, start and end times, and a credit range. Sort by relevance, course number, title, or open seats.

JSON backups include recent searches. To retain a course code, the browser checks its subject against the bundled catalogs and up to 256 additional subjects from catalogs opened in this browser. The extra subject list stays in this browser, so restoring a backup elsewhere can omit searches for unfamiliar subjects.

When restriction lists have been loaded, a CPS-only section is labeled “Restricted to CPS (College of Professional Studies) students”. A course whose loaded sections are mixed is labeled “Some sections are CPS only”.

Course pages show the description, prerequisite and corequisite trees, and “prerequisite for”, and can refresh that course’s sections from Banner.

### Schedules

A week calendar, overlap warnings, and a generator. The survey covers days, times, format, campus, professors, blocked times, breaks, and workload. A plain-language box is parsed in the browser and is not sent to an assistant. Results are ranked, with reasons, and the page says why nothing fits. Copy CRNs produces a comma-separated list of five-digit registration numbers. Calendar export writes an `.ics` file for America/New_York, including finals. Share image uses the term for the title and shows private time blocks as "Blocked".

A variable-credit course, where Banner’s low and high differ, gets a whole-number stepper on that row. The default is Banner’s `creditHours` when it falls inside the range, otherwise the low end.

### Degree plan

If the importer cannot separate the headers, import text with each header on its own line. If the PDF font cannot display a character, use Export text.

View Plan files carry repeated course rows and chosen hours. Credit ranges, substitutions, and equivalences are local to the app. When the name and program match a saved plan, choose whether to create a new copy or update the existing plan. Updating keeps the requirement setup, substitutions, and equivalences. View Plan exports shorten course titles to 30 characters. An update keeps the saved full title when a shortened title uniquely matches it in the same section.

A course-wide substitution can use the first available copy. Once the course is in the plan, you can bind the substitution to a specific row. Review any substitutions marked "row missing" after changing or removing repeated courses or importing shortened titles.

Import a degree-audit View Plan PDF or a text file, or start a blank plan. Edit it, flag duplicate rows and missing prerequisites, total the credits, and export the same A4 Helvetica layout as a PDF or as text. A blank plan can pull courses in from the primary schedule. The same credit stepper is on variable-credit rows.

A catalog audit loads a year, program, and concentration from the academic catalog. It checks substitutions, petitions, waivers, equivalences, NUpath, and university-wide minimums. When a course is missing a prerequisite, the page can suggest another semester, using about two years of offering history.

### Rooms, professors, and alerts

Free rooms are the classrooms with no meeting in the current snapshot at the time you pick. Times are Northeastern campus time. A professor page lists that person’s sections and a teaching calendar.

Watch a section from its course page. Check now and the optional open-tab timer query up to 40 distinct courses per request, separately for each term. A failed request or missing section leaves its previous check time unchanged. Browser notifications are optional. Alerts after the browser is closed need Web Push, below.

Settings stores appearance and a JSON export and import of schedules, plans, and saved courses. Those stay in `localStorage`. The catalog snapshot stays in IndexedDB.

Settings accepts complete version 1 JSON backups up to 16 MiB. It rejects duplicate IDs within an editable list, including course row IDs across a degree plan. Repeated course codes can have distinct row IDs. If this browser cannot save the replacement, the current data and alerts stay unchanged. Imports keep this browser’s seat check interval, automatic checks and notification settings. If either watchlist has entries, choose which list to keep. Automatic checks send course codes to this server. With sync enabled, an active Web Push subscription syncs only the first 40 sections on the chosen watchlist across all terms. New watches go first. Import preserves list order. Additional sections stay on your local list without closed-browser alerts.

Deep links: `/search?q=`, `/course/202730/CS/3000`, `/section/202730/<crn>`, `/schedule`, `/degree`, `/rooms`, `/professors`, `/watchlist`, `/settings`, `/legal`.

Banner and the academic catalog do not send CORS headers, so Next.js route handlers proxy them. A live course refresh is cached for a minute.

See [PARITY.md](PARITY.md) for how this site lines up with the Swift app.

## Instructor emails

An instructor email is kept only when the domain is exactly `northeastern.edu` or `neu.edu`. The domain must be ASCII and match one of those names after case folding, so a subdomain (`husky.neu.edu`, `coe.northeastern.edu`), a trailing dot, a non-ASCII lookalike, and any other address are dropped. Several addresses in one Banner field are split, and only the allowed ones are kept. An obfuscated address, written with words or brackets instead of `@` and `.`, is not an exact address, so it is dropped. An omitted email stays omitted.

Live Banner responses go through that filter. Bundled snapshots and catalogs cached on disk are normalized with the same filter when they are loaded or saved.

## Student privacy

Term Organize has no accounts or analytics. It reads degree-audit files in the browser and discards student headers, the original filename and unrecognized lines. Opening an older backup or saved session removes those fields too. Text and PDF downloads use generic filenames. The JSON backup and local storage use the same list of planner fields.

Keep personal details out of custom names, titles, labels and notes. The app filters recognizable email addresses, local file paths, student identifiers and repeated student header values. It matches names of up to four letters as whole words, so a name like `Al` does not remove `Fall` or `Algebra`. It also filters a name after `Student:` or `Student Name:` and numbers after `Student ID`, `Student Number` or `NUID`, even if the number is short. It keeps reminders such as `Bring student ID to lab` and has no separate phone number filter. An email needs a local part and a dotted domain with a final letter-only label of at least two characters. A nine-digit ID can be continuous or grouped as 3-3-3 or 3-2-4 with a consistent separator. Spaced groups need an ID label, so room lists like `Rooms 101 102 103` are kept.

Plan names, program codes, course titles and blocked time labels save when you leave the field or press Enter. If a draft looks personal, a message below it names the field and the saved plan leaves the draft out. You can still correct it in the editor. Substitution notes and professor names that look personal stay in the editor and are not saved. After a save leaves text out, a notice at the bottom of the page names the affected fields. If the browser cannot save the change, the draft stays and the editor says it was not saved. Leaving the editor or reloading discards unsaved drafts.

You can leave a degree plan name blank. The editor and JSON backups keep the empty name. Plan buttons, schedule suggestions and View Plan exports show `Degree Plan` in its place. A blank schedule name stays empty in storage and shows `My schedule` on the home page, plan buttons and copy suggestions.

When the filter changes planner text in a saved session, the app lists the affected fields before its first write. Successful JSON and audit imports also list affected fields. The filter can miss personal details. Review files before sharing them. Earlier downloads are unchanged.

The app checks course codes, subjects and five-digit CRNs against the loaded term before putting them in search links. Built-in shorthand can also appear in links. Other search text stays in memory in the current tab so Back restores the latest query and results. Clearing the box, replacing the query, reloading the page or closing the tab discards that text. New history entries include verified course codes in catalog form (for example, `CS 3000`), verified CRNs and shorthand. Previously saved CRNs can come from other terms and are kept without rechecking them. Older entries such as `cs3000` without a space are discarded because they can be usernames. Avoid putting personal details in a link yourself because the browser sends the original URL before the app runs.

Automatic course lookups send course subjects and numbers and request flags for attributes and prerequisite evidence to the app server. It can query Banner for catalog data. The browser compares course titles and applies your declared equivalences locally.

Choosing a program sends its catalog page URL to this server. The URL includes the program path and, for an archived edition, the catalog year. Loading catalog years, the program index and university-wide requirements also sends the corresponding page URLs. The server fetches public catalog pages from Northeastern and keeps them in memory by URL. It reuses each page for up to one week.

If you turn on closed-browser seat alerts, this server stores the push subscription, revision, check interval and last run time. For the first 40 watched sections across all terms it stores the term, CRN, course subject and number, last seat and waitlist counts and waitlist alert choice. It uses these only for alerts.

## Web Push seat alerts

Closed-browser alerts stay off until the server has a VAPID key pair. Generate one and put it in `.env.local` (that file is not committed):

```bash
npx web-push generate-vapid-keys
```

```
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@example.com
```

Restart the server, reopen the site, open Seat alerts, and turn on “Also alert when this browser is closed.” After each server restart, reopen the site so the sender starts, and leave the server running. With VAPID configured, the sender starts on a request to `/api/banner/terms`, `/api/push/subscribe`, or `/api/push/vapid`. It wakes about once a minute and checks Banner for subscriptions whose interval has elapsed (the watchlist setting, from 1 to 120 minutes). Subscriptions are stored in `data/built/push-subscriptions.json`. Run one server process per subscription file. The sender and subscription routes serialize changes within that process.

To stop closed-browser alerts, turn off **Also alert when this browser is closed** while online. The browser saves a pause on watchlist sync before requesting removal. It unsubscribes locally after the server confirms deletion. If saving the pause fails, sync can continue. Check browser storage and choose **Retry removal**. Erasing local plans keeps any push subscription and the current sync setting, including a pause while removal is pending.

## License

The build includes the web dependency inventory in `NOTICE.md` and the package copyright and license texts in `WEB-LICENSES.txt` in the standalone directory. Packaging checks both files against the archive.

GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Portions of the schedule search, Banner parsing, and requisite handling derive from [SearchNEU](https://github.com/sandboxnu/searchneu) and stay under the same license.
