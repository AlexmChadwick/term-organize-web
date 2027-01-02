# Feature parity

This site ports the user-facing behavior of Term Organize that a browser can do. The Swift test suites are ported assertion by assertion (see Tests). Native-only surfaces are called out below.

**Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.**

| Swift area | Web | Status |
| --- | --- | --- |
| `Core/Models` (courses, sections, days, requisites, terms, colors) | `src/lib/models.ts` | Ported |
| `Core/Banner` client, parsers, catalog builder | `src/lib/banner.ts`, `src/lib/banner-server.ts`, `src/app/api/banner/*`, `src/app/api/catalog/[term]` | Ported. The server holds the Banner cookie. Course HTML is cached for 60 seconds. `POST /api/catalog/:term` downloads every section of any term Banner lists (`CatalogBuilder.merge` / `CatalogRepository.syncTerm`) and keeps it on disk. The browser keeps a copy in IndexedDB. |
| `Core/ProgramCatalog` | `src/lib/degree/catalog-parser.ts`, `src/app/api/catalog-site` | Ported. HTML is cached for a week. |
| `Logic/Search` (typos, shorthand, filters, index) | `src/lib/search.ts`, `src/lib/catalog-index.ts`, `/search` | Ported |
| Course page: description, requisite trees, postreqs, sections, seats | `/course/[term]/[subject]/[number]` | Ported. Opening a course refreshes seats from Banner. A course the open term does not list is read from Banner’s course catalog (`CourseCatalogEntryView`): title, credits, prerequisites, and corequisites, with a note when it is not offered this term or was retired. |
| Section page and CRN links | `/section/[term]/[crn]` | Ported. Opening a term that is not on disk builds that term’s catalog, then the CRN is resolved in it. |
| Schedule plans, week calendar, conflicts | `/schedule` | Ported |
| Constraint generator, scoring, reasons, empty explanations, relaxations | `src/lib/schedule/*` | Ported. The page uses the Swift limits (5,000 results, 0.9s exhaustive pass, then a sample) and runs the search in a Web Worker. The week is browsed one option at a time. Very large combinations can be sampled, and the page says when the search was not exhaustive. |
| Preferences survey | `/schedule` | Ported. Time of day, limits and how strict they are, days off, class-day layout, blocked times, breaks, gaps, lunch length, classes and hours per day, format, seats, campus, professors, a credit target, and hide-full. |
| Natural-language preferences (`ScheduleAssistant`, Apple Intelligence) | `src/lib/nl.ts` | Web substitute. A deterministic reader uses the same cues (times, days off, lunch, format, seats). It does not call a model. |
| Export `.ics`, copy CRNs, share image | `/schedule`, `src/lib/ics.ts` | Ported. The ICS export includes weekly meetings aligned to the first class day, final exams (timed and all-day), America/New_York VTIMEZONE, and RFC 5545 line folding. The image is a PNG download. |
| Degree-plan text import/export | `src/lib/degree-format.ts` | Ported, including the View Plan line layout. |
| Degree-plan PDF import | `src/lib/pdf-text.ts` (pdf.js) | Ported in the browser. |
| Degree-plan PDF export (A4, Helvetica 12 pt, dash bullets) | `src/lib/degree-pdf.ts` | Ported |
| Plan editing, credits, duplicate and prerequisite checks, autofill | `/degree` | Ported. Prerequisites the open term does not list come from Banner’s course catalog (`CourseInfoStore.requisiteLookup`). |
| Semester-move suggestions (`DegreePlanReordering`, offering history) | `src/lib/degree/reordering.ts`, `src/lib/offering-history.ts`, `/api/banner/offerings` | Ported. The degree plan lists a move when a course is missing a prerequisite or has no section in the open term. An empty schedule lists the same moves for the blocking courses when a degree-plan semester matches the term. History covers about two years of Northeastern terms, summers included, and is cached. |
| Whole-plan checks and reorganization (`DegreePlanFeasibility`, `DegreePlanReorganization`, `DegreePlanReorganizeSheet`) | `/degree`, `src/lib/degree/feasibility.ts`, `src/lib/degree/reorganization.ts`, `src/components/plan-review.tsx` | Ported. Upcoming semesters show offering, meeting and co-op warnings. Reorganize plan previews coordinated changes, explains the finish estimate and lets you accept individual changes. See [Degree plan checks](#degree-plan-checks). |
| Degree audit, optimal matching, substitutions, petitions, waivers | `src/lib/degree/audit.ts` | Ported. A petition is a replacement on a requirement; a waiver removes it; “count a course” forces a placement. |
| NUpath and university-wide minimums | `src/lib/degree/nupath.ts`, catalog university-wide page, `CourseAttributeRepository` | Ported. Attributes for a course the open term has no sections of are looked up from recent terms. GPA and residency stay unchecked because a plan has no grades, matching the app. |
| Equivalences and renumbered courses | `src/lib/equivalences.ts`, `src/lib/degree/suggestions.ts`, degree plan editor | Ported. Declare “CS 2500 counts as CS 2510” on the plan. A course the newest catalog no longer lists can prompt “Does CS 2510 count as CS 2100?” (Confirm or Dismiss). A substitution that is likely a renumbering can become “Same course, new number.” |
| Older-term catalog checks | Catalog year picker on `/degree`, on-demand term catalogs, `POST /api/banner/course-info` | Ported. Catalog years come from catalog.northeastern.edu. Course sections for any Banner term are downloaded on demand, and each course’s description is read from that term. Catalog entries (prerequisites, credits, mutual exclusions) for a course the term does not list are fetched from Banner’s effective-dated catalog and cached on disk. |
| Waitlist display | `src/lib/models.ts` (`sectionIsOpen`, `waitlistLabel`), `src/components/*`, `src/lib/watchlist.ts` | Web addition. A section with `waitCapacity` above 0 shows `Waitlist <waitCount>/<waitCapacity>` next to its seats. A section with `waitCount` above 0 is not open even with seats (freed seats go to the waitlist first): it reads Waitlist in orange, is left out of "N of M open" and the Open seats filter, and raises no seat alert. Catalogs saved without the waitlist fields read as 0. One helper, `openSeats` (0 when `waitCount` is above 0, else the seats), feeds every openness read: seat aggregates and the Open seats sort, `SeatText`, generator hide-full and min-seats, the Open seats only preference and `sectionIsFull`, the schedule section picker, the plan "full" warning, and watch seeding and alerts. Status reads Full with no seats, otherwise orange with "0 of N open"; the `Waitlist n/cap` fact is the only place the word appears. Decisions: `waitCount` above 0 with `waitCapacity` 0 is not open and shows `Waitlist n` with no cap; cross-listed sections take seats from `crossListAvailable` but do not aggregate `waitCount`, so a queue on a sibling cross-list section is not seen. The plan "full" warning reads `is full · <waitlistLabel>` (Swift: `N waitlist spots left`), so the `noticesExplainConflictsAndFullSections` expectation in `src/lib/schedule/support.swift.test.ts` is now `Waitlist 0/5` and no longer mirrors the Swift original. The `section()` fixture in `src/lib/shell.swift.test.ts` now sets `waitlistCount` to 0 when seats are open, so it no longer mirrors the Swift original. The web-only test `fullNoticeNamesTheQueueOnlyWhenThereIsOne` in `src/lib/schedule/support.swift.test.ts` checks that the plan "full" warning reads `Waitlist n/cap` with a queue and a cap, `Waitlist n` with a queue and no cap, and just `is full` with no queue. |
| Seat watch | `/watchlist`, `src/lib/watchlist.ts`, `src/lib/push-sender.ts` | Ported. The tab polls Banner on a timer. With `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` set, a service worker and an in-process sender deliver the same alert after the browser is closed. Without those keys, closed-browser alerts stay off. |
| Free rooms | `/rooms` | Ported from the snapshot’s meetings, in campus time. |
| Professors and teaching calendars | `/professors`, `/professor/[name]` | Ported from section instructors in the snapshot. |
| Home, recents, saved courses, up next | `/` | Ported. Saving a course from its page lists it on the home page. Up next is the web stand-in for the widget. |
| Settings, onboarding, calendar hours, weekends, dark mode | `/settings` and the header | Ported |
| Legal text, AGPL, SearchNEU attribution | `/legal`, `/license`, `NOTICE.md` | Ported |
| Persistence | `localStorage` (`term-organize.user.v1`), IndexedDB catalog cache, JSON export/import | Web substitute for on-device storage. |
| Deep links (`AppLink`) | `/course/202710/CS/3000`, `/section/202710/<crn>`, `/schedule`, `/search?q=` | Ported as URLs. |
| `DesignSystem` (accent, course colors, radius, dark mode) | `src/app/globals.css`, `courseColorIndex` | Ported. Northeastern red `#C8102E` / `#F24555`, 22 px cards, and the same 64-bit djb2 course-color hash as `CourseColor.forCode`. |
| iCloud / CloudKit (`Services/CloudSync`) | JSON export/import | Omitted. There is no account and no cross-device sync. |
| Widgets (`NEUClassSearchWidgets`) | Up next on the home page | Omitted as home-screen widgets. |
| Live Activities | Up next while the tab is open | Omitted. |
| Siri / App Intents / Spotlight | Site search and URLs | Omitted. |
| Mac-only windows, menus, and multi-window course UI | Responsive pages | Omitted. The same tasks are pages. |
| Catalog snapshot tool (`Tools/CatalogSnapshot`) | `data/term-202710.json.gz`, `data/term-202730.json.gz`, `POST /api/catalog/[term]`, `POST /api/catalog/[term]/details` | Fall 2026 and Spring 2027 ship with descriptions. Another term’s sections are downloaded on demand, then each course’s description, requisites, and catalog title are read from that term’s Banner pages (a batch at a time) and stored. Catalog archives are JSON, not LZFSE. |

## Degree plan checks

- The editor checks each nonempty semester that has not ended in campus time. A stored catalog for the exact Banner term takes precedence over seasonal history. Summer A, Summer B and full Summer have separate catalogs. History warnings are predictions. Unchecked seasons stay unknown.
- The planner skips offering and section checks for co-op work experience. The planner and audit recognize COOP 3945 and COOP 3946 even without titles. They also recognize titles starting with "Co-op Work Experience" or "Co-op Experience" and the title "Cooperative Education". They check COOP 0601 and Introduction to Cooperative Education as classes.
- The planner looks for one distinct section per class in each term, ignoring seats, pins and schedule preferences. Untimed sections do not clash. A check that exhausts 100,000 section trials is inconclusive. Placements allow up to 20 credits, or four credits of classes alongside a co-op.
- Full Summer overlaps both Summer A and Summer B. The same full Summer sections must fit both halves. Credits count against the limit in each overlapping session. The planner treats A and B as consecutive, so an A course can fulfill a prerequisite for B. Concurrent courses can satisfy corequisites.
- With a program loaded, the header uses the first semester that satisfies the audit. A problem after that point leaves the estimate alone. Without a complete audit, the proposal compares the last planned semesters. These estimates are unofficial.
- Reorganize plan keeps completed work, past terms and co-ops fixed. Starting 14 days after a semester's approximate start, the search keeps its rows in place and excludes it as a destination. If an overlapping semester can still change, the planner tries to resolve meeting conflicts by moving classes from that semester. This allowance is a planning estimate.
- The search checks prerequisites and corequisites from the destination catalog when available, along with offerings, section times and credit limits. It tries existing semesters and missing fall and spring terms within the plan, then summer sessions, then one replacement for a requirement before adding later semesters. Replacements need known hours from a catalog or cached course details. A variable-credit replacement uses Banner's default hours or the low end of the range.
- With an audit loaded, the full proposal must keep each satisfied rule and counted check. A plan that meets the total credit minimum must still meet it after the changes. A delay names only prerequisites still missing at the original finish in the proposed plan.
- The Web Worker tries up to six replacements per affected row. It checks possible finish dates in order, starting at the original finish. It can add up to eight missing Spring, Summer A, Summer B or Fall semesters after that point. Existing semesters and full Summer do not count toward the eight. A missing full Summer that starts no later than a finish being tried is still checked.
- The search stops at 60,000 nodes across all attempts or 15 seconds of worker time. It can miss an arrangement. Review unknown offerings and requisites before accepting.
- The preview shows only changed semesters. Accepting a subset may leave conflicts. A move keeps the row and chosen credits and clears its old term's CRN. A replacement gets a new row ID. The action only edits the degree plan. Saved schedules stay unchanged.

## Tests

The full Vitest suite covers core models, Banner parsers, search, catalog and shell support, schedule generation, preferences, degree plans and PDF round-trip, the audit, NUpath, substitutions, prerequisite and course-info lookup, offering history, calendar ICS export, and cloud-sync merge rules. Cloud sync itself is not in the product UI.

Playwright (`e2e/main.spec.ts`) covers home, search, a course, a section, a schedule, rooms, settings, legal text, professors, the watchlist, and a degree-plan PDF import/export plus an audit.

`feasibility.swift.test.ts` and `reorganization.swift.test.ts` cover the Swift semester checks and proposals, including prerequisite cascades, co-ops, elective alternatives, delays and selective acceptance, plus web-only regressions for co-op offering checks, overlapping summer sessions, semesters under way, gap semesters, delay reasons and variable-credit replacements. `e2e/reorganization.spec.ts` checks the review dialog, saved changes, co-ops without sections, catalog precedence, the audit finish estimate and missing history on desktop and emulated mobile Chromium.

## Still not the iOS app

- No iCloud, widgets, Siri, Spotlight, or Live Activities.
- Natural-language preferences are a deterministic reader, not Apple Intelligence.
- Web Push seat alerts run only when the server has VAPID keys. The sender is an in-process timer, so the Next.js server has to be running.
- Catalog archives are JSON, not LZFSE.
- GPA and residency stay unchecked, matching the app, because a plan has no grades.
