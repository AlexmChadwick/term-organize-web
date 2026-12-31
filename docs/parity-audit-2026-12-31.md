# Term Organize feature parity audit

Date: 2026-12-31

**Term Organize is unofficial. It is not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.**

This audit compares the four ports with the Swift reference on the default branches listed below. It covers user-facing features, settings, export formats, and data sources. Status is taken from source on those commits. Existing `PARITY.md` and README claims were checked against code and were not treated as evidence by themselves.

No application code was changed for this audit. `NOTICE.md` was left as it is. Catalog snapshots were not edited. This document does not include student personal data.

## Snapshots

| Role | Repository | Branch | Commit |
| --- | --- | --- | --- |
| Swift reference (iPhone, iPad, Mac) | [Northeastern-Term-Organize](https://github.com/AlexmChadwick/Northeastern-Term-Organize) | `main` | `c699cf3811d5537a7f979ba54026fdfe92f04cb1` |
| Web | [term-organize-web](https://github.com/AlexmChadwick/term-organize-web) | `main` | `841e36aee7fa85c76178b488f13726e2f253a681` |
| Android | [term-organize-android](https://github.com/AlexmChadwick/term-organize-android) | `main` | `6c826c35c2989a1db2689b4da4bd142fa9cf0da3` |
| Linux (Rust GTK4) | [term-organize-linux](https://github.com/AlexmChadwick/term-organize-linux) | `main` | `2a903e1a76d1d99f970be30fd75a5cf73c2b1d0b` |
| Windows (C#) | [term-organize-windows](https://github.com/AlexmChadwick/term-organize-windows) | `main` | `05991446c84aa18a180ed00f4ebe94de75740b74` |

The other four repositories were cloned read-only at those default-branch commits. Open pull requests were listed with `gh pr list` on 2026-12-31. Every open pull request in that listing is a draft.

## How to read the matrix

| Status | Meaning |
| --- | --- |
| present | The port exposes the same user-facing job as the Swift app, including the main controls. |
| partial | Some of the job is there, but a control, default, window, or rule differs in a way a user can hit. |
| missing | The job is not available in the port UI. Logic that exists only in tests or unused modules is still missing for the user. |
| n/a | The Swift surface is Apple-only. A platform stand-in is noted when one exists. |

Apple in the matrix is the Swift reference. iPhone and Mac differences are called out in the evidence column when they matter.

File paths are relative to each repository root.

## Data sources

| Source | Swift | Web | Android | Linux | Windows |
| --- | --- | --- | --- | --- | --- |
| Banner class search at `nubanner.neu.edu` (`StudentRegistrationSsb`) | present | present | present | present | present |
| Academic catalog at `catalog.northeastern.edu` | present | present | present | present | present |
| Bundled Fall 2026 (`202710`) and Spring 2027 (`202730`) | present | present | present | present | present |
| Other Banner terms downloaded on demand | present | present | present | present | present |
| Offering history, about two years, summers included | present | present | present | present | partial |
| Instructor emails kept only for `northeastern.edu` or `neu.edu` | present | present | present | present | present |
| Local MCP helper over bundled catalogs and saved plans | present | missing | missing | present | present |

Evidence:

- Swift Banner client: `TermOrganizeKit/Sources/TermOrganizeKit/Core/Banner/BannerClient.swift`. Bundled catalogs: `NEUClassSearch/Resources/Catalog/term-202710.catalog`, `term-202730.catalog`. Offering window: `TermOrganizeKit/Sources/TermOrganizeKit/Services/OfferingHistory.swift` and `OfferingHistoryRepository.swift`. Email rule: `InstructorEmail.institutional` in `TermOrganizeKit/Sources/TermOrganizeKit/Core/Banner/BannerModels.swift`. MCP: `TermOrganizeKit/Sources/TermOrganizeMCP/main.swift`, `docs/MCP.md`.
- Web Banner proxy: `src/lib/banner-server.ts`, `src/app/api/banner/*`. Catalog site proxy: `src/app/api/catalog-site`. Bundled: `data/term-202710.json.gz`, `data/term-202730.json.gz`. Offering default window 24 months: `src/lib/offering-history.ts` (`windowMonths ?? 24`), `src/lib/banner-server.ts`. Email filter: `src/lib/instructor-email.ts`. No MCP server in this repository.
- Android Banner: `app/src/main/java/app/termorganize/core/banner/BannerClient.kt`. Bundled: `app/src/main/assets/catalog/term-202710.json.gz`, `term-202730.json.gz`. Offering window 24 months: `logic/offering/OfferingHistoryRepository.kt`. Email filter: `Instructor.institutionalEmail` in `core/model/Models.kt`. No MCP server.
- Linux Banner: `crates/core/src/banner.rs`. Bundled: `data/catalog/term-202710.catalog`, `term-202730.catalog`. Offering window 24 months: `crates/core/src/offering.rs`. Email filter: `crates/core/src/email.rs`. MCP: `crates/mcp/`.
- Windows Banner: `src/TermOrganize.Core/Banner/Client.cs`. Bundled gzip and `.catalog` files under `src/TermOrganize.Core/Catalog/`. Offering history on the degree page uses a 36 month floor and at most 16 terms: `src/TermOrganize.App/Shell/DegreePage.cs` (`RecentTermsAsync`). Email filter: `InstructorEmail` in `src/TermOrganize.Core/Banner/Models.cs`. MCP: `src/TermOrganize.Mcp/`.

Windows offering history is marked partial because the degree page asks for 36 months and caps the list at 16 terms, while the Swift repository describes about two years.

## Privacy defaults that affect the matrix

These defaults are part of the user-facing product, so they are listed before the feature tables.

| Rule | Swift | Web | Android | Linux | Windows |
| --- | --- | --- | --- | --- | --- |
| Keep student name and ID on View Plan import | On by default. Toggle "Keep student name and ID for exports" starts on. `NEUClassSearchiOS/Features/DegreePlan/DegreePlanImportSheet.swift`, `NEUClassSearchMac/DegreePlans/MacDegreePlanImportSheet.swift` | Off by default. Checkbox "Save student name and ID with the next imported plan". `src/app/degree/page.tsx` | Always kept. Parser writes both fields. `logic/degree/DegreePlan.kt`, `ui/AppModel.kt` `importText` | Kept when present in the import. `crates/core/src/degree_format.rs` | Kept when present. `src/TermOrganize.Core/Degree/Format.cs` |
| Include student name and ID in PDF or text export | Off by default. `DegreePlanExportSheet.swift`, `MacDegreePlanExportSheet.swift` | Off unless the export checkbox is set for that export. `src/app/degree/page.tsx` | PDF export includes the name whenever `studentName` is set. `ui/AppModel.kt` `exportPlanPdf` | Off unless Settings "Include student name and ID in exports" is on. Default false. `crates/core/src/model/user.rs`, `crates/app/src/ui.rs` | Off unless the export checkbox is checked. Print leaves them out. `src/TermOrganize.App/Shell/DegreePage.cs`, `Degree/ExportOptions.cs` |
| JSON or file backup of user data | Swift Settings has erase, and no JSON export control in `SettingsView.swift` or `MacSettingsData.swift` | Export JSON writes the full local record, including any saved student name and ID. `src/app/settings/page.tsx` | Export data writes the full user document. `ui/AppModel.kt` `exportUser` | Export omits student fields unless the include setting is on. `crates/core/src/store.rs` `export_json` | Export writes the full `UserData.json`, including student fields. `UserDataStore.ExportTo`, README privacy section |
| New watch alerts for waitlist spots | Off. `notifyOnWaitlist = false` in `UserModels.swift` | On. `src/lib/watchlist.ts` `newWatchItem` sets `notifyOnWaitlist: true`. Watchlist page has no toggle | On. `logic/watchlist/Watchlist.kt` seeds `notifyOnWaitlist = true`. Watch screen has no toggle | Off. `WatchItem::seed` in `crates/core/src/model/user.rs`. Watchlist row has a Waitlist checkbox | Off unless the user turns on "Also alert for a waitlist spot". `UserDataStore.Watch`, `WatchPage.cs` |
| iCloud strips student name and ID before upload | Yes. README privacy section, `CloudSyncModel.syncedForm` | No iCloud. JSON backup keeps them | No iCloud. JSON backup keeps them | Folder sync strips them. `crates/core/src/sync.rs` | Folder sync strips them. `src/TermOrganize.Core/Sync/CloudSync.cs` |

Web import is stricter than Swift. Android PDF export is looser than Swift. Those two differences are privacy gaps even though the surrounding degree-plan feature is present.

## Feature matrix

### Home, browse, and saved courses

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Home or catalog landing with recents and saved courses | present | partial | partial | partial | partial | Swift: `CatalogHomeView.swift`, `HomeSections.swift`. Web home lists saved and recent codes: `src/app/page.tsx`. Android home is term chips, next classes, and refresh: `ui/Screens.kt` home. Linux and Windows have a Saved sidebar page: `crates/app/src/ui.rs`, Windows `MainWindow` sidebar. |
| Subjects directory | present | partial | partial | present | present | Swift: `SubjectsDirectoryView.swift`. Web home shows busy subject chips that open search: `src/app/page.tsx`. Android search filters show the first 24 subjects: `Screens.kt`. Linux `subjects_page`. Windows `SubjectsPage` in `CatalogPages.cs`. |
| NUpath directory of courses by area | present | missing | partial | missing | missing | Swift: `NUPathDirectoryView.swift`, `NUPathCoursesView.swift`. Web and Windows expose NUpath as a search filter, not a directory. Android home lists NUpath chips that start a filtered search: `Screens.kt`. Linux search has NUpath filters; no directory page. |
| Quick searches | present | missing | missing | missing | partial | Swift: `HomeQuickSearches.swift`. Windows search landing shows example queries: `SearchPage.cs` `SearchExampleCache`. |
| Saved courses full list | present | partial | missing | present | present | Swift: `SavedCoursesView.swift`. Web home shows at most 8 saved codes. Linux and Windows Saved pages. Android has no saved-courses screen in `Screens.kt`. |
| Up Next for the current or next class | present | partial | present | partial | partial | Swift widgets and Mac menu bar: `UpNextWidget.swift`, `MacUpNextMenu.swift`. Web home "Up next" while the tab is open: `src/app/page.tsx`, `src/lib/upcoming.ts`. Android Glance Up Next widget: `widget/Widgets.kt`. Linux header subtitle via `crates/core/src/upnext.rs`. Windows tray flyout: `UpNextWidget.cs`. |
| Class Agenda for today | present | missing | present | missing | missing | Swift: `TodayScheduleWidget.swift`. Android agenda widget: `agenda_widget.xml`. Web home shows the next three meetings, not a day agenda. |

### Search

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Codes, titles, instructors, CRNs, shorthand, small typos | present | present | present | present | present | Swift: `SearchEngine.swift`. Web: `src/lib/search.ts`, `src/app/search/page.tsx`. Android: `logic/search/SearchEngine.kt`. Linux: `crates/core/src/search.rs`. Windows: `src/TermOrganize.Core/Search/SearchEngine.cs`. |
| All / Undergrad / Grad | present | present | present | present | present | Swift: `DegreeLevelFilter` in `SearchEngine.swift`. Web search filters. Android chips. Linux and Windows README and search UI. |
| Filters: subject, NUpath, level, credits, campus, class type, instruction, days, times, honors, open seats, no prerequisites, no corequisites | present | partial | partial | partial | present | Swift multi-select sheet: `SearchFiltersSheet.swift`. Web has the same filters except class type, and subject, campus, and level are single-select: `src/app/search/page.tsx`. Android has the filters, credits are minimum chips, campuses are capped at 8, class types at 6, subjects at 24: `Screens.kt`. Linux class type is one dropdown, subject is a text field: `crates/app/src/ui.rs`. Windows filter row plus All filters: `SearchPage.cs`. |
| Sort by relevance, number, title, open seats | present | present | partial | present | present | Web sort control. Linux header dropdown. Windows sortable table. Android search UI in `Screens.kt` does not show a sort control. |
| Empty query with no extra filters shows a landing, not every course | present | present | present | missing | missing | Swift landing: `SearchTabView.swift` `isLanding`. Web landing copy when query and filters are empty: `src/app/search/page.tsx`. Android `browsing` branch. Linux `search_page` always runs search and keeps 250 rows. Windows `SearchPage.Run` fills the table from the engine, which lists matching courses for an empty query, and keeps 200 rows. |
| Filters alone can list courses | present | present | present | present | present | Swift engine empty text with filters: `SearchEngine.swift`. Web `searchFilterCount`. Android search runs when filters are set. Linux and Windows search on the current filters. |
| Preferred campus applied to a new search | present | missing | missing | missing | present | Swift: `SearchTabView.swift`, `MacSearchView.swift`. Web stores `preferredCampus` in `src/lib/user.ts` and cloud-sync tests, and Settings has no campus control. Android stores the field in `UserData.kt` and Settings does not edit it. Linux stores `preferred_campus` in `model/user.rs` and the GTK settings page does not edit it. Windows Settings and search start with the preferred campus: `SettingsPages.cs`, `SearchPage.cs`. |
| CRN hit and professor hits | present | present | present | partial | partial | Web search shows a CRN card and professor chips. Android shows CRN and professor rows. Linux activating a section copies the CRN (`PARITY.md` and `ui.rs`); professor hits depend on the search response. Windows open PR #34 is specifically about surfacing professor and CRN hits, so current `main` is treated as partial. |
| Search result cap | present | partial | partial | partial | partial | Web shows 80 (`search/page.tsx`). Android shows 80. Linux shows 250. Windows shows 200. Swift lists the result set from the engine. |
| Recent searches | present | present | present | partial | present | Web and Android show history chips. Windows records searches of length 2 or more. Linux search page does not show a recent-search list in the section read for this audit. |

### Course and section pages

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Description, credits, NUpath, sections, seats, waitlist | present | present | present | present | present | Swift: `CourseDetailContent.swift`. Web: `src/components/course-view.tsx`. Android course screen in `Screens.kt`. Linux course window in `ui.rs`. Windows `CourseWindows.cs`. |
| Prerequisite and corequisite trees | present | present | present | present | present | Swift: `RequisiteTreeView.swift`. Web requisite tree in `course-view.tsx`. Android `RequisiteTree`. Linux `outline.rs`. Windows `RequisiteTreeView.cs`. |
| Leads to / prerequisite for | present | present | present | present | present | Swift: `CourseDependentsView.swift`. Web "Prerequisite for" and dependents. Android "Prerequisite for". Linux "Leads to". Windows "Courses this course leads to". |
| CPS restriction note | present | present | present | present | present | Swift: `SectionRestriction.swift`. Web: `src/lib/restrictions.ts`. Android: `SectionRestriction.kt`. Linux README CPS section, commit message of `2a903e1`. Windows README and `CpsNotes`. |
| Waitlist means the section is not open | present | present | present | present | present | Swift: `CourseSection.openSeats` in `CourseSection.swift`, `docs/PARITY.md`. Web: `src/lib/models.ts` `openSeats`. Android: `Models.kt`. Linux: `open_seats`. Windows: `CourseSection.OpenSeats`. Seat wording still differs by port; see correctness gaps. |
| Live seat refresh when a course opens | present | partial | partial | present | present | Swift setting "Auto-refresh seats". Web course page always fetches `/api/banner/course` on open (`course-view.tsx`), and the Settings checkbox labeled with that preference actually gates watchlist polling (`src/lib/app-state.tsx`). Android has Refresh seats; `autoRefreshSeats` is stored and unused in UI. Linux and Windows honor auto-refresh on the course page (`ui.rs`, `CourseWindows.cs`, Windows Settings). |
| Page for a course the open term does not list | present | present | partial | present | present | Swift: `CourseCatalogEntryView.swift`. Web: `CatalogEntry` in `course-view.tsx`. Linux course lookup in `course_page.rs`. Windows `FetchCourseInfoAsync` described in `PARITY.md` and Banner client. Android course screen reads the open catalog; older-term check is a separate button. |
| Save, watch, copy CRN, add to schedule | present | present | present | present | present | Course and section actions on each port. |
| Section page | present | present | partial | partial | partial | Web: `src/app/section/[term]/[crn]/page.tsx`. Swift has `SectionDetailView.swift`. Other ports open section detail from the course or search hit. |
| Variable credit stepper | present | present | present | present | present | Swift: `VariableCredits.swift`. Web: `src/components/credit-stepper.tsx`. Android, Linux, and Windows READMEs and credit controls. |

### Schedules

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Named plans, primary plan, add and remove courses | present | present | present | present | present | Swift schedule features. Web `src/app/schedule/page.tsx`. Android schedule screen. Linux schedules page. Windows `SchedulesPage.cs`. |
| Week calendar, weekends, hour range, conflicts | present | partial | partial | partial | present | Swift Settings set start and end hours from 0 to 24. Web calendar hours are limited to start 6 to 12 and end 16 to 23: `src/app/settings/page.tsx`. Android uses stored hours and Settings has no hour controls. Linux uses stored hours and Settings has weekends, not hour pickers. Windows Settings has day start and end: `SettingsPages.cs`. |
| Generator, ranking, reasons, no-results help | present | present | present | present | present | Swift: `ScheduleGenerator.swift`, `ScheduleNoResults.swift`. Web schedule page and `src/lib/schedule/*`. Android generate UI. Linux Generate. Windows Generate. |
| Preferences survey fields | present | present | partial | present | present | Swift fields in `SchedulePreferences.swift`: time of day, limits, days off, layout, caps, gaps, breaks, lunch, blocked times, format, campus, seats, instructors, credit target. Web survey: `src/app/schedule/page.tsx`, `src/components/schedule-survey.tsx`. Linux PARITY survey list and `ui.rs`. Windows `PreferencesSurvey.cs`. Android schedule screen shows description, hide full, include online, and generate; the full survey is thinner than Swift. |
| Presets: morning person, night owl, long weekends, compact days | present | missing | present | missing | present | Swift: `SchedulePreferencesView.swift`. Android chips call `applyPreset`. Windows survey lists `SchedulePreset`. Web preset helpers exist only in tests (`src/lib/schedule/swift-fixtures.ts` says presets are not exported by the web app). Linux presets exist in `model/preferences.rs` and tests; the GTK schedule page has no preset chips. |
| Written week description | present | partial | partial | partial | partial | Swift uses on-device Apple Intelligence: `ScheduleAssistant.swift`. Ports use a deterministic reader: web `src/lib/nl.ts`, Android `PreferencesParser.kt`, Linux `nl.rs`, Windows `NaturalLanguage.cs`. |
| Star favorites and apply a generated week | present | missing | partial | missing | partial | Swift: `ScheduleGeneratorView.swift`. Web can apply a generated week (`Use this week`) and stores `favoriteCombinations`, with no star control on `schedule/page.tsx`. Android generate cards call `selectCombination`; no favorite star in `Screens.kt`. Linux generate toolbar has no favorite control; open PR #43. Windows generate can apply a result; no favorite control in `SchedulesPage.cs`. |
| Autofill from a matching degree-plan semester | present | partial | present | present | present | Web has an Autofill button. Open PR #42 adds preview and undo. Android, Linux, and Windows expose autofill. |
| Semester-move suggestions when a schedule cannot be built | present | present | present | present | present | Swift: `ScheduleReorderSuggestions.swift`. Web: `src/components/semester-moves.tsx`. Android no-results moves. Linux `reorder.rs`. Windows `ReorderSuggestions.cs`. |
| Pin a section or CRN | present | present | present | present | present | Each port stores selected CRNs on the plan. |

### Degree plans and the unofficial audit

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Import View Plan PDF | present | present | present | present | present | Swift import sheets. Web pdf.js import. Android PDF picker and open-with. Linux `pdftotext` plus `degree_format::parse`. Windows PDF import. |
| Import View Plan text | present | present | present | partial | partial | Web accepts PDF or text. Android import reads PDF or text bytes. Linux and Windows user actions are PDF import and drag or open-with. |
| Edit semesters, credits, duplicates, prerequisite warnings | present | present | present | present | present | Degree pages on each port. |
| Export PDF in the View Plan layout | present | present | present | present | present | Swift PDF renderer. Web `src/lib/degree-pdf.ts`. Android `DegreePlanPdf.kt`. Linux `degree_format::pdf`. Windows `Degree/Pdf.cs`. |
| Export or copy plan text | present | present | missing | partial | missing | Swift copy uses `DegreePlanFormat.text(..., includeStudent: false)`. Web Export text. Linux print path builds `degree_format::text`. Android UI exports PDF only. Windows degree page exports PDF. |
| Catalog year, program, and concentration pickers | present | present | partial | missing | present | Swift: `DegreeRequirementsSetupSheet.swift`. Web year, program, and concentration controls: `src/app/degree/page.tsx`. Android loads the current undergraduate and graduate indexes and has no year picker: `AppModel.fetchPrograms`, `fetchRequirements` uses `CatalogYear.containing(now)`. Linux asks for a typed catalog path and hardcodes `CatalogYear::containing(2026, 10)`: `ui.rs` `load_requirements`. Windows year, program, and concentration combo boxes: `DegreeRequirementsPane.cs`. |
| Audit, substitutions, petitions, waivers, count a course | present | present | partial | partial | present | Web substitution form includes waiver and petition. Android audit lists rules and petition questions, and waiver buttons cover the first 12 rules: `Screens.kt`. Linux shows audit lines, equivalences, and petition questions in `ui/gap.rs`; the requirements load path is the typed catalog path above. Windows requirements pane has Count a course, Petition, and Waive. |
| NUpath and university-wide checks | present | present | present | present | present | Swift: `DegreeNUpath.swift`. Each port has NUpath audit code. GPA and residency stay unchecked on Swift because a plan has no grades; ports follow that limit where documented. |
| Equivalences and renumbering prompts | present | present | present | present | present | Swift equivalence sheets. Web suggestions and declare controls. Android equivalence suggester. Linux equivalence section. Windows counts-as and renumbering. |
| Offering history and semester moves | present | present | present | present | partial | See data sources. Windows window differs. |
| Whole-plan feasibility and coordinated reorganization | present | missing | missing | missing | missing | Swift: `DegreePlanFeasibility.swift`, `DegreePlanReorganization.swift`, plan warnings and reorganize sheet. No port `main` contains this assessment. |
| Autofill a blank plan from the schedule | present | present | partial | missing | present | Web blank plan can pull from the primary schedule. Windows autofill copies the matching semester. Linux open PR #45. Android README says a matching semester can fill the schedule; the reverse blank-plan preview is thinner. |
| Drag courses between semesters | present | missing | missing | present | present | Swift Mac drag. Linux drag. Windows drag onto a semester. Web and Android use edit controls. |
| Unofficial audit disclaimer | present | present | present | present | present | Swift requirements screens. Ports show the unofficial notice on legal or degree surfaces. |

### Watchlist, rooms, professors

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Watch a section and alert when a seat opens | present | present | present | present | present | Swift watchlist. Web `/watchlist`. Android `SeatWorker.kt`. Linux timer and `--seat-watch`. Windows watch page and background check. |
| Optional waitlist-spot alerts, default off | present | partial | partial | present | present | See privacy defaults. Web and Android turn waitlist alerts on for every new watch and do not offer the Swift toggle. |
| Check interval | present | partial | partial | partial | present | Mac Settings: 5, 10, 15, 30, or 60 minutes. iOS leaves timing to the system. Web allows 1 to 120 minutes. Linux allows 5 to 120 in steps of 5. Android uses WorkManager about every 15 minutes and Settings has an on/off switch only. Windows offers the Mac intervals. |
| Background checks after the app is closed | present | partial | present | partial | present | Web closed-browser alerts need VAPID keys and a running server: README Web Push section. Linux needs the optional timer or portal. Android WorkManager. Windows scheduled check after Exit. |
| Free rooms at a chosen day and time | present | present | partial | present | present | Swift: `RoomsTabView.swift`. Web date and time: `src/app/rooms/page.tsx`. Android lists rooms free for the next 30, 60, or 90 minutes from now: `RoomsScreen`. Linux and Windows draw a day timeline. |
| Room inspector with the day's or week's classes | present | missing | partial | partial | present | Swift: `RoomView.swift`, `MacRoomInspector.swift`. Web lists free rooms and links a busy room to the course; there is no room page. Android room route lists term bookings. Linux timeline labels classes. Windows inspector has day or week view: `RoomsPage.cs`, `PARITY.md`. |
| Building page | present | missing | missing | missing | partial | Swift: `BuildingView.swift`. Windows rooms page groups by building. |
| Preferred campus filters free rooms | present | missing | missing | missing | present | Swift rooms use preferred campus. Windows rooms read `PreferredCampus`. |
| Professor directory, page, teaching calendar, institutional email | present | present | present | present | present | Swift professor views. Web `/professors` and professor view. Android, Linux, and Windows professor pages. |
| Rate My Professors search for school 696 | present | missing | present | missing | partial | Swift: `ProfessorPage.swift`. Android opens the school 696 search URL. Windows professor window opens a Rate My Professors search without the school id: `CourseWindows.cs`. Web and Linux have no such button. |

### Settings, legal, sync, and platform surfaces

| Feature | Apple | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Current term picker | present | present | present | present | present | Swift Settings and toolbar. Web header. Android home chips. Linux and Windows header or title bar. |
| Refresh term, last updated, clear downloaded data | present | partial | partial | missing | partial | Swift Settings course-data section. Web can rebuild the open term and does not show last updated or clear downloaded data. Android can refresh the open term from home. Windows reload downloads the term. Linux term menu downloads a missing term. |
| Preferred campus | present | missing | missing | missing | present | See search. |
| Auto-refresh seats on course open | present | partial | missing | partial | present | See course pages. Linux Settings switch labeled for automatic watch checks writes `auto_refresh_seats`, and the seat timer reads that same field. |
| Show weekends | present | present | present | present | present | Settings on each port. |
| Calendar start and end hours | present | partial | missing | missing | present | See schedules. |
| Appearance: light, dark, or system | partial | present | present | present | present | Swift follows the system; the Settings files read for this audit have no appearance picker. Web, Android, Linux, and Windows offer an appearance control. Android also has dynamic color. |
| Seat notification permission, test notification | present | partial | partial | partial | present | Swift Settings. Web browser notification checkbox. Android notification permission is requested by the worker path; Settings has background checks only. Linux uses `notify-send`. Windows has toast toggle, check now, and test notification. |
| Erase schedules, plans, watchlist, and saved courses | present | present | missing | missing | missing | Swift erase confirmation. Web "Erase local data". Android, Linux, and Windows Settings read for this audit have export and import, and no erase control. |
| Onboarding or first-run unofficial notice | present | present | partial | present | present | Swift onboarding and Mac welcome. Web home notice. Linux first-run alert. Windows welcome dialog. Android shows the disclaimer in Settings and README; a first-run sheet was not found in `Screens.kt`. |
| About, licenses, AGPL, SearchNEU credit, unofficial notice | present | present | present | present | present | Swift About and Licenses. Web `/legal` and `/license`. Android Settings legal section. Linux About. Windows Settings license text. `NOTICE.md` in each repository. |
| JSON export and import of user data | missing | present | present | present | present | Port stand-in for moving data without iCloud. |
| iCloud sync | present | missing | missing | partial | partial | Swift CloudKit. Linux and Windows folder sync. Web and Android document that iCloud is unavailable and offer JSON. |
| Widgets | present | missing | present | missing | partial | Swift WidgetKit. Android Glance widgets. Windows Widgets Board is packaged only. Web home Up Next is a page stand-in. |
| Siri, App Intents, Spotlight | present | missing | partial | partial | partial | Swift: `ClassSearchIntents.swift`, `SpotlightIndexer.swift`. Android launcher shortcuts and AppSearch fallback. Linux GNOME search provider. Windows jump list. Web URLs and site search. |
| Deep links `termorganize://` and `neuclasssearch://` | present | partial | present | present | present | Swift `Info.plist` and routers. Web uses site URLs; watch alerts still mint `termorganize://` URLs in `src/lib/watchlist.ts`. Android manifest schemes. Linux `links.rs`. Windows protocol registration. |
| PDF open-with for a degree plan | present | partial | present | present | present | Swift registers PDF. Web imports from a file picker. Android, Linux, and Windows register PDF open. |
| Print | present | missing | missing | present | present | Mac print commands. Linux Ctrl+P. Windows print dialog. Web and Android have no print command. |
| Mac menus, multi-window courses, menu bar Up Next | present | n/a | n/a | partial | partial | Linux and Windows carry menus, shortcuts, and course windows as desktop stand-ins. |
| Local MCP helper | present | missing | missing | present | present | See data sources. |
| Drag a degree-audit PDF onto the window | present | missing | missing | present | partial | Mac drop target. Linux `DropTarget`. Windows packaged open-with. Web and Android use a picker. |

## Export formats

| Export | Swift | Web | Android | Linux | Windows | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Schedule `.ics` with weekly meetings, finals, America/New_York | present | present | present | present | present | Swift `ScheduleExporter.swift`. Web `src/lib/ics.ts`. Android `ScheduleExport.kt`. Linux `schedule::ics`. Windows `IcsWriter.cs`. |
| Add the schedule to the system calendar | present | missing | present | missing | present | Swift EventKit. Android `CalendarContract`. Windows Appointments API with `.ics` fallback. Linux and web ask the user to import the `.ics` file. |
| Schedule PNG | present | present | present | present | present | Share image or export image on each port. |
| Copy CRNs | present | present | present | present | present | Schedule export actions. |
| Degree plan PDF | present | present | present | present | present | See degree plans. Student-detail defaults differ. |
| Degree plan text | present | present | missing | partial | missing | See degree plans. |
| User data JSON or file | missing | present | present | present | present | Port addition. |
| Print schedule, plan, or watchlist | present | missing | missing | present | present | Mac, Linux, and Windows print. |

## Open pull requests

Listed with `gh pr list --state open` on 2026-12-31. All of these pull requests are drafts. A gap is marked covered only when an open pull request's title and changed files address that gap on that repository. Stacked pull requests whose base is not `main` are listed with that base.

### Northeastern-Term-Organize

| PR | Title | Covers a port gap? |
| --- | --- | --- |
| [#14](https://github.com/AlexmChadwick/Northeastern-Term-Organize/pull/14) | Scrub non-institutional instructor emails from bundled catalogs | Reference-repo catalog hygiene. Not a port feature gap. |
| [#13](https://github.com/AlexmChadwick/Northeastern-Term-Organize/pull/13) | Use a plain hyphen in the exported calendar name | Reference export wording. Not a port feature gap. |
| [#11](https://github.com/AlexmChadwick/Northeastern-Term-Organize/pull/11) | Add Course: search the semester's catalog, then all loaded catalogs, then allow add by code | Reference add-course search. Android [#42](https://github.com/AlexmChadwick/term-organize-android/pull/42) ports this. |

### term-organize-web

| PR | Title | Gap coverage |
| --- | --- | --- |
| [#48](https://github.com/AlexmChadwick/term-organize-web/pull/48) | Enforce a content security policy and keep backup alert choices local | Privacy hardening for backups and alerts. Does not add the missing waitlist toggle. |
| [#47](https://github.com/AlexmChadwick/term-organize-web/pull/47) | Prepare Term Organize web 1.1.0 for release review | Base is `test/web-privacy-xss-hardening`. Release prep. |
| [#46](https://github.com/AlexmChadwick/term-organize-web/pull/46) | Make offline, slow and unavailable catalog states recoverable across the web app | Catalog error recovery. |
| [#45](https://github.com/AlexmChadwick/term-organize-web/pull/45) | Browse hourly room availability and inspect classroom schedules | Covers the missing room inspector and hourly room browse. |
| [#44](https://github.com/AlexmChadwick/term-organize-web/pull/44) | Preserve Unicode names across search, sorting, PDF and calendar export | Correctness for names in search and exports. |
| [#43](https://github.com/AlexmChadwick/term-organize-web/pull/43) | Check degree plan feasibility and preview coordinated semester changes | Covers missing degree-plan feasibility. |
| [#42](https://github.com/AlexmChadwick/term-organize-web/pull/42) | Preview and undo schedule autofill from degree plans and saved schedules | Covers partial schedule autofill. |
| [#41](https://github.com/AlexmChadwick/term-organize-web/pull/41) | Speed up catalog search, schedule ranking and degree audits | Performance. Not a missing feature. |
| [#40](https://github.com/AlexmChadwick/term-organize-web/pull/40) | Show the active term's Class Agenda on Home | Covers missing Class Agenda on Home. |
| [#39](https://github.com/AlexmChadwick/term-organize-web/pull/39) | Keep student details private and validate Web schedule exports | Privacy and export validation. Current `main` already defaults View Plan student fields off. |
| [#38](https://github.com/AlexmChadwick/term-organize-web/pull/38) | Improve mobile layouts, keyboard navigation and contrast across planning pages | Accessibility. |
| [#37](https://github.com/AlexmChadwick/term-organize-web/pull/37) | Fix degree audit retakes, NUpath attributes and co-op credit handling | Audit correctness. |
| [#36](https://github.com/AlexmChadwick/term-organize-web/pull/36) | Fix Banner catalog parsing, partial refreshes and term switching | Catalog correctness. |
| [#35](https://github.com/AlexmChadwick/term-organize-web/pull/35) | Update web parity notes and check added lines for Unicode dashes | Docs and dash guard. |
| [#33](https://github.com/AlexmChadwick/term-organize-web/pull/33) | Fix nested prerequisite parsing, section checks and reverse course links | Requisite correctness. |
| [#32](https://github.com/AlexmChadwick/term-organize-web/pull/32) | Fix watchlist transitions, missing CRNs and partial term refreshes | Watchlist correctness. The changed watchlist page does not by itself prove the missing waitlist toggle is added; confirm on the PR before closing that gap. |
| [#31](https://github.com/AlexmChadwick/term-organize-web/pull/31) | Recover damaged browser storage and validate JSON backups | Storage and backup validation. |
| [#30](https://github.com/AlexmChadwick/term-organize-web/pull/30) | Align calendar, registration CRN and schedule image exports with Swift | Export correctness. |
| [#28](https://github.com/AlexmChadwick/term-organize-web/pull/28) | Fix natural language schedule limits, days off and class formats | Natural-language preference correctness. |
| [#27](https://github.com/AlexmChadwick/term-organize-web/pull/27) | Align schedule presets, pinned section filtering and explanations with Swift | Covers missing schedule presets. |
| [#25](https://github.com/AlexmChadwick/term-organize-web/pull/25) | Align web search, degree matching and credit choices with Swift | Search, degree matching, and credits. |

### term-organize-android

| PR | Title | Gap coverage |
| --- | --- | --- |
| [#46](https://github.com/AlexmChadwick/term-organize-android/pull/46) | Remember More tab list derivations and benchmark them | Performance. |
| [#45](https://github.com/AlexmChadwick/term-organize-android/pull/45) | Add instrumented and Robolectric smoke tests for the Android release variant | Tests. |
| [#44](https://github.com/AlexmChadwick/term-organize-android/pull/44) | Prepare Android 1.1.0 signing, R8 verification and store drafts | Base is `docs/android-parity-and-dash-guard`. Release prep. Touches degree PDF files; confirm whether student-detail consent landed here as well as in #30. |
| [#43](https://github.com/AlexmChadwick/term-organize-android/pull/43) | Profile and speed up Android catalog search, schedule generation and degree audit | Performance. |
| [#42](https://github.com/AlexmChadwick/term-organize-android/pull/42) | Port degree-plan add-course search from Swift to Android | Covers add-course search. |
| [#41](https://github.com/AlexmChadwick/term-organize-android/pull/41) | Audit Android screens for TalkBack labels, touch targets, and contrast | Accessibility. |
| [#40](https://github.com/AlexmChadwick/term-organize-android/pull/40) | Port degree-plan feasibility from Swift to Android | Covers missing degree-plan feasibility. |
| [#39](https://github.com/AlexmChadwick/term-organize-android/pull/39) | Correct Android docs and notices, and block new dash characters in CI | Docs and dash guard. |
| [#38](https://github.com/AlexmChadwick/term-organize-android/pull/38) | Match Swift for Android calendar export and CRN copying | Export correctness. |
| [#37](https://github.com/AlexmChadwick/term-organize-android/pull/37) | Match Swift when reading schedule descriptions on Android | Natural-language preference correctness. |
| [#36](https://github.com/AlexmChadwick/term-organize-android/pull/36) | Match Swift prerequisite, restriction and equivalence handling on Android | Requisite and equivalence correctness. |
| [#34](https://github.com/AlexmChadwick/term-organize-android/pull/34) | Protect Android user data during JSON import and recovery | Backup correctness. |
| [#33](https://github.com/AlexmChadwick/term-organize-android/pull/33) | Align Android course search and AppSearch fallback with Swift | Search correctness. |
| [#32](https://github.com/AlexmChadwick/term-organize-android/pull/32) | Keep Android seat alerts and missing CRNs accurate across terms | Watchlist correctness. |
| [#31](https://github.com/AlexmChadwick/term-organize-android/pull/31) | Protect cached catalogs and course descriptions during Banner refreshes | Catalog correctness. |
| [#30](https://github.com/AlexmChadwick/term-organize-android/pull/30) | Require consent for student details in degree PDFs and preserve row credits | Covers Android PDF export of student details without consent. |
| [#28](https://github.com/AlexmChadwick/term-organize-android/pull/28) | Align schedule blockers and move suggestions with Swift | Schedule no-results correctness. |

### term-organize-linux

| PR | Title | Gap coverage |
| --- | --- | --- |
| [#48](https://github.com/AlexmChadwick/term-organize-linux/pull/48) | Make GTK room schedules readable and let Tab leave long result lists | Base is `feat/linux-gtk-a11y-shortcuts`. Room readability and keyboard access. |
| [#47](https://github.com/AlexmChadwick/term-organize-linux/pull/47) | Prepare Linux 1.1.0 for Flathub and signed GitHub drafts | Base is `test/linux-flatpak-appimage-verify`. Release prep. |
| [#46](https://github.com/AlexmChadwick/term-organize-linux/pull/46) | Choose a catalog year, program and concentration for Linux degree plans | Covers the typed-path catalog load and hardcoded catalog year. |
| [#45](https://github.com/AlexmChadwick/term-organize-linux/pull/45) | Preview a new degree plan with courses from My Schedule | Covers blank-plan preview from the schedule. |
| [#44](https://github.com/AlexmChadwick/term-organize-linux/pull/44) | Verify Flatpak and AppImage layouts and ship missing notices | Packaging. |
| [#43](https://github.com/AlexmChadwick/term-organize-linux/pull/43) | Save schedule favorites and apply generated sections on Linux | Covers missing favorites and apply. |
| [#42](https://github.com/AlexmChadwick/term-organize-linux/pull/42) | Reduce allocations in catalog search, schedule generation and degree matching | Performance. |
| [#41](https://github.com/AlexmChadwick/term-organize-linux/pull/41) | Recover from malformed MCP requests and protect private plan text on Linux | MCP privacy and robustness. |
| [#40](https://github.com/AlexmChadwick/term-organize-linux/pull/40) | Improve GTK keyboard navigation, accessible labels and error feedback | Accessibility. |
| [#39](https://github.com/AlexmChadwick/term-organize-linux/pull/39) | Align Linux Banner decoding, refreshes and term switching with Swift | Catalog correctness. |
| [#38](https://github.com/AlexmChadwick/term-organize-linux/pull/38) | Match Linux requisite evaluation and reverse prerequisite links to Swift | Requisite correctness. |
| [#37](https://github.com/AlexmChadwick/term-organize-linux/pull/37) | Correct Linux parity, installation instructions and package notices | Docs. |
| [#36](https://github.com/AlexmChadwick/term-organize-linux/pull/36) | Keep seat alerts accurate across waitlists, outages and terms | Watchlist correctness. |
| [#34](https://github.com/AlexmChadwick/term-organize-linux/pull/34) | Protect local user data and validate folder sync snapshots | Storage and sync correctness. |
| [#33](https://github.com/AlexmChadwick/term-organize-linux/pull/33) | Align Linux MCP section availability with Swift and test response privacy | MCP correctness and privacy. |
| [#31](https://github.com/AlexmChadwick/term-organize-linux/pull/31) | Redact degree plan headers, validate imports and test PDF credit parity | Degree import and export privacy. Current `main` already defaults export include off. |
| [#30](https://github.com/AlexmChadwick/term-organize-linux/pull/30) | Align Linux degree audit and requisite handling with Swift | Audit correctness. |
| [#29](https://github.com/AlexmChadwick/term-organize-linux/pull/29) | Align Linux schedule preference parsing with Swift examples | Natural-language preference correctness. |

### term-organize-windows

| PR | Title | Gap coverage |
| --- | --- | --- |
| [#48](https://github.com/AlexmChadwick/term-organize-windows/pull/48) | Cache search text per catalog index and trim schedule generation allocations | Performance. |
| [#47](https://github.com/AlexmChadwick/term-organize-windows/pull/47) | Add offline end-to-end smoke suite for the Windows release build | Tests. |
| [#46](https://github.com/AlexmChadwick/term-organize-windows/pull/46) | Bound Windows JSON imports, contain folder sync and keep private data out of diagnostics | Privacy and import bounds. |
| [#45](https://github.com/AlexmChadwick/term-organize-windows/pull/45) | Prepare Windows 1.1.0 signing, release checks and distribution drafts | Base is `test/win-msix-packaging-verify`. Release prep. |
| [#44](https://github.com/AlexmChadwick/term-organize-windows/pull/44) | Verify Windows installers and ship runtime, icons and license notices | Packaging. |
| [#43](https://github.com/AlexmChadwick/term-organize-windows/pull/43) | Port Swift Up Next: active plan by term window, full tray flyout and widget card | Covers partial Up Next. |
| [#42](https://github.com/AlexmChadwick/term-organize-windows/pull/42) | Improve high contrast and keyboard access in the Windows shell and Free Rooms | Accessibility. |
| [#41](https://github.com/AlexmChadwick/term-organize-windows/pull/41) | Harden folder sync validation, concurrent writes, and backup recovery | Sync correctness. |
| [#40](https://github.com/AlexmChadwick/term-organize-windows/pull/40) | Audit schedule generator conflicts, walking time, pins and ranking | Generator correctness. |
| [#39](https://github.com/AlexmChadwick/term-organize-windows/pull/39) | Port Swift NUpath and repeat parity tests for the degree audit | Tests for NUpath and repeats. |
| [#38](https://github.com/AlexmChadwick/term-organize-windows/pull/38) | Degree audit PDF import hardening and export fidelity | PDF correctness. |
| [#37](https://github.com/AlexmChadwick/term-organize-windows/pull/37) | Audit requisite trees against Swift: score rounding, HTML edge cases, cross-listed equivalences | Requisite correctness. |
| [#35](https://github.com/AlexmChadwick/term-organize-windows/pull/35) | Show shortcuts in the Windows menus and name shell controls for Narrator | Accessibility. |
| [#34](https://github.com/AlexmChadwick/term-organize-windows/pull/34) | Match Swift CPS badges and surface professor and CRN search hits | Covers partial CRN and professor search hits. |
| [#33](https://github.com/AlexmChadwick/term-organize-windows/pull/33) | Harden UserData imports and keep seat checks out of sync records | Storage correctness. |
| [#32](https://github.com/AlexmChadwick/term-organize-windows/pull/32) | Keep watchlist seat alerts consistent across terms and saved checks | Watchlist correctness. |
| [#30](https://github.com/AlexmChadwick/term-organize-windows/pull/30) | Align schedule printing and calendar exports with Swift | Export and print correctness. |
| [#29](https://github.com/AlexmChadwick/term-organize-windows/pull/29) | Align Windows schedule preference parsing with Swift survey behavior | Natural-language preference correctness. |

No open pull request on Linux or Windows ports degree-plan feasibility. No open pull request on web, Android, Linux, or Windows adds the local MCP helper to a port that lacks it. No open pull request adds a NUpath directory to web, Linux, or Windows.

## Prioritized gaps

Privacy and correctness come first. A gap already addressed by an open pull request is marked covered, so it is not counted as untouched work. Current `main` still lacks the feature until that pull request lands.

### 1. Privacy

1. **Android degree PDF export writes the student name whenever one is stored, with no export consent.** Evidence: `app/src/main/java/app/termorganize/ui/AppModel.kt` `exportPlanPdf`. Covered by Android [#30](https://github.com/AlexmChadwick/term-organize-android/pull/30). Confirm Android [#44](https://github.com/AlexmChadwick/term-organize-android/pull/44) does not reintroduce the old export path.
2. **Android import always stores student name and ID.** Evidence: `DegreePlan.kt` parser and `AppModel.importText`. Swift lets the user turn keeping off before save. No open Android pull request title covers an import opt-out. Android [#30](https://github.com/AlexmChadwick/term-organize-android/pull/30) covers export consent.
3. **Web and Android turn waitlist-spot alerts on for every new watch, and neither watch screen offers the Swift toggle.** Evidence: web `src/lib/watchlist.ts`; Android `Watchlist.kt` and `WatchScreen`. Swift default is off, with "Also notify for waitlist spots". Linux and Windows match the Swift default and expose a control. Web [#32](https://github.com/AlexmChadwick/term-organize-web/pull/32) and Android [#32](https://github.com/AlexmChadwick/term-organize-android/pull/32) touch watchlist correctness; confirm whether they add the toggle and restore the default.
4. **JSON backups on web, Android, and Windows include saved student name and ID.** Web Settings warns about this. Android and Windows export the full user document. Linux export follows the include setting. This is a human decision: match Linux redaction, or keep a full backup and warn the same way on every port.
5. **Web closed-browser seat alerts store a push subscription and watched sections on the server.** Documented in the web README and `src/lib/legal.ts`. This is required for Web Push. It is a privacy difference from the on-device Swift watchlist.
6. **Web, Android, and Windows have no local MCP helper.** Linux and Windows MCP servers exist and have open privacy pull requests: Linux [#33](https://github.com/AlexmChadwick/term-organize-linux/pull/33) and [#41](https://github.com/AlexmChadwick/term-organize-linux/pull/41), Windows [#46](https://github.com/AlexmChadwick/term-organize-windows/pull/46).

### 2. Correctness

1. **Linux degree requirements load a typed path and stamp catalog year 2026.** Evidence: `crates/app/src/ui.rs` `load_requirements`. Covered by Linux [#46](https://github.com/AlexmChadwick/term-organize-linux/pull/46).
2. **Android degree requirements use the current catalog year and have no year picker.** Evidence: `AppModel.fetchPrograms` and `fetchRequirements`. No open Android pull request covers a catalog-year picker.
3. **Degree-plan feasibility and coordinated reorganization are missing on every port.** Evidence: Swift `DegreePlanFeasibility.swift`. Covered on web by [#43](https://github.com/AlexmChadwick/term-organize-web/pull/43) and on Android by [#40](https://github.com/AlexmChadwick/term-organize-android/pull/40). Linux and Windows have no open feasibility pull request.
4. **Web course pages always refresh seats, while the Settings checkbox for `autoRefreshSeats` controls watchlist polling.** Evidence: `src/components/course-view.tsx`, `src/app/settings/page.tsx`, `src/lib/app-state.tsx`. Swift uses that preference for course-page refresh.
5. **Windows offering history uses 36 months and at most 16 terms.** Evidence: `DegreePage.RecentTermsAsync`. Swift uses about two years.
6. **Windows Rate My Professors search omits Northeastern school 696.** Evidence: `CourseWindows.cs`. Core helper `Professors/Page.cs` builds the school 696 URL. The window does not use that helper.
7. **Seat and waitlist wording still differs across ports.** Swift `docs/PARITY.md` is the waitlist rule set. Android `docs/PARITY.md` records seat-text differences with web. Windows `PARITY.md` records spoken-seat differences with the Mac. Open watchlist and catalog pull requests may change some of this; treat wording as unfinished until those land.
8. **Web search omits class type and uses single-select subject, campus, and level.** Evidence: `src/app/search/page.tsx`. Swift filters are multi-select and include class type. Web [#25](https://github.com/AlexmChadwick/term-organize-web/pull/25) is the open search-alignment pull request.
9. **Android audit waiver buttons cover the first 12 rules, and the requirements UI has no catalog-year control.** Evidence: `Screens.kt` degree audit section.
10. **Open correctness pull requests that should be reviewed before new parity work:** web #25, #27, #28, #30, #32, #33, #36, #37; Android #28, #31, #32, #33, #36, #37, #38; Linux #29, #30, #36, #38, #39; Windows #29, #30, #32, #34, #37, #38, #39, #40.

### 3. Missing or partial user-facing features

1. Preferred campus setting and its search and rooms effect: missing on web, Android, and Linux. Windows has it.
2. Calendar hour settings: partial on web, missing on Android and Linux Settings.
3. Clear downloaded catalog data, last updated, and erase saved user data: incomplete outside Swift. Web can erase local data and rebuild a term.
4. Schedule presets: missing in the web and Linux UI. Covered on web by [#27](https://github.com/AlexmChadwick/term-organize-web/pull/27).
5. Schedule favorites: missing in web, Linux, and Windows UI. Covered on Linux by [#43](https://github.com/AlexmChadwick/term-organize-linux/pull/43).
6. Room inspector: missing on web. Covered by web [#45](https://github.com/AlexmChadwick/term-organize-web/pull/45). Android rooms are a free-now list, not the Swift day and time browser.
7. Class Agenda on web Home: missing. Covered by web [#40](https://github.com/AlexmChadwick/term-organize-web/pull/40).
8. NUpath directory: missing on web, Linux, and Windows. Android has chips, not the Swift directory.
9. Saved courses screen: missing on Android. Partial on web.
10. Rate My Professors: missing on web and Linux.
11. Degree plan text export: missing on Android and Windows UI.
12. Print: missing on web and Android.
13. System calendar insert: missing on web and Linux. Android and Windows have a platform calendar path.
14. iCloud: missing on every port. Folder sync is the Linux and Windows stand-in. JSON is the web and Android stand-in.
15. Widgets, Siri, Spotlight: Apple surfaces. Android has widgets and shortcuts. Other ports have partial stand-ins.
16. Local MCP: missing on web and Android. Present on Swift, Linux, and Windows.
17. Linux and Windows search list courses for an empty query. Swift search landing shows suggestions until the user types or adds filters.
18. Android search has no sort control, and several filters are capped lists.

## Human decisions

1. Student name and ID defaults. Swift keeps them on import and leaves them out of export unless the user opts in. Web skips them on import unless the user opts in. Android keeps them and currently exports them with the PDF. Pick one import default and one export default for every port.
2. Whether a JSON backup should include student name and ID. Linux can omit them. Web, Android, and Windows currently include them.
3. Whether waitlist-spot alerts should default off, matching Swift, on web and Android.
4. Whether ports should copy Apple-only surfaces (widgets, Siri, Spotlight, iCloud, Apple Intelligence) or keep the current stand-ins.
5. Whether Windows offering history should use the Swift two-year window.
6. Whether Linux and Windows empty-query search should use the Swift landing screen.
7. Whether web, Android, and Linux should add the preferred campus setting.
8. Open draft pull requests already cover several gaps. Review those before starting duplicate work. This audit does not merge, close, or retarget any pull request.
9. Release-prep pull requests exist on web, Android, Linux, and Windows. This audit does not prepare or publish a release.

## Limits of this audit

- Status is from source reading of the commits above. The apps were not launched on iPhone, Mac, Android, Linux GTK, or Windows for this pass.
- Open pull request coverage uses titles, bases, and changed file lists. A pull request can touch a file without finishing the gap. Confirm on the pull request before closing an item.
- Catalog contents were not inspected or edited.
- No performance numbers are reported.
