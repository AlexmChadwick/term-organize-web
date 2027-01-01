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

`npm start` serves the production build on the same port. Next.js prints a warning because `next.config.ts` sets `output: "standalone"`. The server still answers.

CI checks added text lines for literal U+2013, U+2014, and U+2212. Use an ASCII hyphen or an explicit escape such as `\u2013` in code.

- Pull requests compare the PR head with its merge base with the target branch.
- Pushes to an existing branch compare the previous and new tips. If a force-push leaves the previous tip outside the checkout, CI fetches it by SHA. If that fails, the check stops and identifies the missing baseline.
- A new feature branch uses its merge base with `origin/main`. Initial pushes to main, branches without a common ancestor, and branches created before main exists use Git’s empty tree, so every text line is checked.

Run `python3 scripts/check-dashes.py origin/main...HEAD` to check committed branch changes locally. Run `python3 scripts/test-check-dashes.py` to test the comparisons in temporary Git repositories. CI runs both checks before `npm ci`, `typecheck`, `lint`, `test`, `build`, and `e2e` (see `.github/workflows/ci.yml`).

`npm run e2e` drives the flows in Chromium, once at desktop size and once at phone size. Locally it starts `npm run dev` when nothing is already listening on port 43123. CI runs the suite against the production build. Install the browser once:

```bash
npx playwright install chromium
npm run e2e
```

## What it does

Search, a week schedule, a degree plan, free rooms, professor calendars, and seat alerts. The header picks the term. Fall 2026 and Spring 2027 are already on disk. For other terms, the server downloads sections from Banner on demand and stores them on disk. Course details load in batches. The browser caches the catalog in IndexedDB.

### Seats and waitlists

The section seat line shows **N of M open**. When no seats remain, it reads **Full** for a positive seat capacity and `0 of 0 open` for zero capacity. If Banner reports seats left but people are waiting, those seats go to the queue first and the line reads `0 of M open`.

The waitlist label shows the count and capacity, such as `Waitlist 7/10`, even when the count is zero. If there is no positive waitlist capacity, only a positive count gets a label, such as `Waitlist 7`.

Search totals, the open-seats filter, and “Hide full sections” use that same rule. On a schedule you can ask for any section, “Waitlist is fine”, or “Open seats only”.

### Search

Search by course code, title, instructor, or CRN. Shorthand such as `fundies`, `linalg`, and `orgo` is expanded, and a small typo still matches a longer title word. Filters: All, Undergrad, or Grad (undergrad is a course number below 5000, grad is 5000 and up), plus subject, campus, level, in person or online, open seats, honors, no prerequisites, no corequisites, NUpath, meeting days, start and end times, and a credit range. Sort by relevance, course number, title, or open seats.

The app checks Banner restrictions in batches, including for the bundled terms. A section marked “Restricted to CPS (College of Professional Studies) students” has a known CPS-only restriction. A course gets that label only when every section is known to be CPS only. If at least one is CPS only and the rest include other or unknown restrictions, the course says “Some sections are CPS only”. Missing labels do not guarantee eligibility.

Course pages show descriptions, prerequisites, corequisites, and courses that require this one. They try to refresh seats from Banner on opening and show the snapshot if the refresh fails.

With focus on a search result or section row, use Up and Down to move between rows and update the details panel. Arrow keys in the search field, filters, links, and buttons leave the row selection alone.

### Schedules

The weekly calendar shows timed meetings. Chosen sections without weekly times appear under **Online / TBA**. Schedule notices flag conflicts and full sections. When a notice offers removal, the button names the affected CRNs for screen readers.

The generator ranks schedules using your preferences. The survey covers days, times, format, campus, professors, blocked times, breaks, and workload. A plain-language box is parsed in the browser and is not sent to an assistant. The page explains the rankings or why nothing fits. Copy CRNs, export an `.ics` file (America/New_York, including a final when the section has one), or save a PNG with Share image.

A variable-credit course, where Banner’s low and high differ, gets a whole-number stepper on that row. The default is Banner’s `creditHours` when it falls inside the range, otherwise the low end.

### Degree plan

Import a degree-audit View Plan PDF or a text file, or start a blank plan. The editor totals credits, flags missing prerequisites, and marks duplicate rows individually. Removing one copy leaves the others in place. Export the plan as an A4 PDF in Helvetica or as plain text. A blank plan can pull courses in from the primary schedule. The same credit stepper is on variable-credit rows.

Student name and ID are skipped by default. You can save them for one import and separately include them in one PDF or text export. If the importer cannot separate the student headers, import text with each header on its own line. Check the plan name and course titles before sharing. The plan name also appears in the filename and PDF title. If the PDF font cannot display a character, use Export text. Select student details again if you want them included.

View Plan files carry repeated course rows and chosen hours. Credit ranges, substitutions, and equivalences are local to the app. When the name and program match a saved plan, choose whether to create a new copy or update the existing plan. Updating keeps the requirement setup, substitutions, and equivalences. View Plan exports shorten course titles to 30 characters. An update keeps the saved full title when a shortened title uniquely matches it in the same section.

A course-wide substitution can use the first available copy. Once the course is in the plan, you can bind the substitution to a specific row. Review any substitutions marked "row missing" after changing or removing repeated courses or importing shortened titles.

A catalog audit loads a year, program, and concentration from the academic catalog. It checks substitutions, petitions, waivers, equivalences, NUpath, and university-wide minimums. When a course is missing a prerequisite, the page can suggest another semester, using about two years of offering history.

### Rooms, professors, and alerts

Free rooms are the classrooms with no meeting in the current snapshot at the time you pick. Times are Northeastern campus time. A professor page lists that person’s sections and a teaching calendar.

Watch a section from its course page. While a tab is open, the watchlist refreshes on a timer, or when you press Check now. Browser notifications are optional. Alerts after the browser is closed need Web Push, below.

Settings lets you change appearance and export or import schedules, plans, and saved courses as JSON. The browser saves these settings and records in `localStorage` and caches the catalog snapshot in IndexedDB.

Deep links: `/search?q=`, `/course/202730/CS/3000`, `/section/202730/<crn>`, `/schedule`, `/degree`, `/rooms`, `/professors`, `/watchlist`, `/settings`, `/legal`.

Banner and the academic catalog do not send CORS headers, so Next.js route handlers proxy them. A live course refresh is cached for a minute. Catalog HTML is cached for a week.

See [PARITY.md](PARITY.md) for how this site lines up with the Swift app.

## Instructor emails

An instructor email is kept only when the domain is exactly `northeastern.edu` or `neu.edu`. The domain must be ASCII and match one of those names after case folding, so a subdomain (`husky.neu.edu`, `coe.northeastern.edu`), a trailing dot, a non-ASCII lookalike, and any other address are dropped. Several addresses in one Banner field are split, and only the allowed ones are kept. An obfuscated address, written with words or brackets instead of `@` and `.`, is not an exact address, so it is dropped. An omitted email stays omitted.

Live Banner responses go through that filter. Bundled snapshots and catalogs cached on disk are normalized with the same filter when they are loaded or saved.

## Privacy

There are no accounts or analytics. The browser reads imported PDFs and text files locally. Opening or editing a degree plan can trigger course lookups on the app server. Opening a course page can also trigger a catalog lookup if the selected term does not list that course. Checking semester moves for an empty schedule can also send degree plan course codes.

- `POST /api/banner/course-info` sends up to 80 distinct course codes per request and two flags for attributes and prerequisite evidence. Codes can include courses from your plan, degree requirements, and courses you marked as equivalent. While a degree plan is open, the browser refreshes suggestion evidence after five minutes and retries failed lookups automatically. The browser compares titles and applies your equivalences locally.
- `POST /api/banner/offerings` sends course codes to check when courses are usually offered. The server can query Banner for public course information.

These lookups exclude the imported file and filename, student name and ID, plan name, course titles, semester assignments, credits, and notes.

View Plan imports discard student name and ID headers unless you opt in for that import. Saved details stay in this browser and are never uploaded. Updating a plan without opting in removes any previously saved student headers. Each PDF or text export requires a separate opt-in to include those details. **Export JSON** in Settings creates a full backup that includes any saved student names and IDs regardless of the View Plan export checkbox. Keep the backup private.

If you turn on closed-browser seat alerts, your browser sends its push subscription, polling interval and watchlist to the server. The server stores the subscription, interval and first 40 watched sections to check for openings and send alerts. Each section record includes its identifiers, course title, seat capacity, waitlist alert preference and watch history. The history includes when you added the section, the last check and alert times, and the last known seat and waitlist availability.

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

Restart the server, reopen the site, open Seat alerts, and turn on “Also alert when this browser is closed.” After each server restart, reopen the site so the sender starts, and leave the server running. With VAPID configured, the sender starts on a request to `/api/banner/terms`, `/api/push/subscribe`, or `/api/push/vapid`. It wakes about once a minute and checks Banner for subscriptions whose interval has elapsed (the watchlist setting, from 1 to 120 minutes). Subscriptions are stored in `data/built/push-subscriptions.json`. There is no account.

## License

GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Portions of the schedule search, Banner parsing, and requisite handling derive from [SearchNEU](https://github.com/sandboxnu/searchneu) and stay under the same license.
