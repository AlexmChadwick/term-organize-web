"use client";

import { WeekCalendar, blocksFromSections, courseHref, sectionHref, type CalendarBlock } from "@/components/bits";
import { CreditStepper } from "@/components/credit-stepper";
import { setScheduleRowCredits } from "@/lib/credit-sync";
import { courseCpsNote } from "@/lib/restrictions";
import { defaultChosenCredits, isVariableCredit, rowIsVariable } from "@/lib/variable-credits";
import { SemesterMoves } from "@/components/semester-moves";
import { Button, TextArea, TextInput } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import type { CatalogIndex } from "@/lib/catalog-index";
import { planTermMatches, scheduleSuggestions } from "@/lib/degree-logic";
import { calendarName, sectionsToICS, downloadText, exportableEventCount, NOTHING_TO_EXPORT_NOTICE } from "@/lib/ics";
import { SCHEDULE_PRESETS, presetApplied, togglePreset } from "@/lib/schedule/presets";
import { interpretPreferences } from "@/lib/nl";
import type { CourseKey, CourseSection } from "@/lib/models";
import { DAY_SHORT, courseColorAt, courseColorIndex, dayIndices, keyId, scheduleSummary, sectionChoice, sectionIsOnline, termName, timeLabel } from "@/lib/models";
import { searchCatalog as runSearch } from "@/lib/search";
import { blockedTimeIsValid, emptyPreferences, schedulePreferencesContext, TIME_BANDS, TIME_BAND_RANGE, bandPreference, setBandPreference, type BlockedTime, type TimeBand, type TimePreference } from "@/lib/preferences";
import { ScheduleSurveyExtras } from "@/components/schedule-survey";
import { generateOffThread, type GenerateOutcome } from "@/lib/schedule/generate-client";
import { courseInputsFor, isRepeatedOpenRow, makeCoursesOptional, ScheduleNoResultsText, type ScheduleGenerationResult, type ScheduleNoResults, type ScheduleRowKey, type ScheduleSortOption } from "@/lib/schedule";
import { applyGeneratedCRNs, ensureManualPins, placePlanCourse, removePlanEntry, selectSectionOnPlan } from "@/lib/schedule/pins";
import { ResolvedPlan, removeStaleCRNs, scheduleNotices, type ScheduleNotice } from "@/lib/schedule/plan-edits";
import { applyMoveToPlan, type MoveOption } from "@/lib/semester-moves";
import type { DegreePlan } from "@/lib/requirements";
import { newId, type SchedulePlan } from "@/lib/user";
import { Clock, Wifi } from "lucide-react";
import Link from "next/link";
import { Fragment, useId, useMemo, useState } from "react";

interface Generation {
  key: string;
  index: CatalogIndex;
  outcome: GenerateOutcome | null;
}

interface PendingConfirmation {
  schedule: SchedulePlan;
  degree?: DegreePlan;
  text: string;
}

/** The applied week, plan name and favorites do not change the search. */
function generationKey(plan: SchedulePlan, sort: ScheduleSortOption) {
  const rows = plan.courses.map(({ key, pinnedCRN, isRequired, excludedCRNs, credits }) =>
    [keyId(key), pinnedCRN, isRequired, excludedCRNs, credits],
  );
  return JSON.stringify([plan.id, plan.termCode, rows, plan.filters, plan.preferences, sort]);
}

export default function SchedulePage() {
  const app = useApp();
  const { index, plan, ensurePlan, updatePlan, user, updateUser, termCode, catalogStatus, catalogDetail, catalogError } = app;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ScheduleSortOption>("best");
  const [feedback, setFeedback] = useState<{ planId: string; text: string } | null>(null);
  const [confirmations, setConfirmations] = useState<PendingConfirmation[]>([]);
  const [wish, setWish] = useState("");
  const [generation, setGeneration] = useState<Generation | null>(null);
  const [picked, setPicked] = useState(0);
  const active = plan;
  // Discard the request before rendering another plan or changed inputs. Even
  // switching straight back must not bring back a pending or completed search.
  if (generation && (!active || generation.index !== index || generation.key !== generationKey(active, sort))) {
    setGeneration(null);
  }
  if (feedback && feedback.planId !== active?.id) setFeedback(null);
  // A batch can contain competing suggestions. Confirm only the exact objects
  // that survived the guarded user update, including degree-only moves.
  if (confirmations.length) {
    const applied = confirmations.find(({ schedule, degree }) =>
      schedule === active && (!degree || user.degreePlans.includes(degree)),
    );
    setConfirmations([]);
    if (applied) {
      setGeneration(null);
      setFeedback({ planId: applied.schedule.id, text: applied.text });
    }
  }
  const generating = generation?.outcome === null;
  const results = generation?.outcome?.result;
  const emptyHelp = generation?.outcome?.empty;
  const message = generating ? "Generating schedules…" : generation?.outcome?.message ?? feedback?.text;

  const suggestions = useMemo(() => {
    if (!index) return [];
    return scheduleSuggestions({
      term: index.catalog.term,
      degreePlans: user.degreePlans,
      schedulePlans: user.plans,
      excludingPlanID: active?.id,
      alreadyInPlan: new Set((active?.courses ?? []).map((course) => keyId(course.key))),
      index,
    });
  }, [index, user.degreePlans, user.plans, active]);

  const hits = useMemo(() => {
    if (!index || query.trim().length < 2) return [];
    return runSearch(index, query, { subjects: [], nupaths: [], levels: [], campuses: [], classTypes: [], honorsOnly: false, openSeatsOnly: false, noPrerequisites: false, noCorequisites: false, instruction: "any" }, "relevance").results.slice(0, 6);
  }, [index, query]);

  const resolved = useMemo(() => (active ? new ResolvedPlan(active, index) : null), [active, index]);
  const selected = resolved?.selectedSections ?? [];

  const canExport = useMemo(() => !!resolved && exportableEventCount(resolved.selectedSections) > 0, [resolved]);

  const notices = useMemo(() => {
    if (!resolved) return [];
    return scheduleNotices(resolved, index ? termName(index.catalog.term) : termCode, !index);
  }, [resolved, index, termCode]);

  function current() {
    return active ?? ensurePlan();
  }

  function applyNoticeFix(notice: ScheduleNotice) {
    if (!active || !notice.fix || notice.fix.kind !== "removeSections") return;
    const crns = notice.fix.crns;
    updatePlan(active.id, (item) => removeStaleCRNs(crns, item));
  }

  function colorFor(section: CourseSection) {
    const course = resolved?.entries.find((entry) => entry.selected.includes(section))?.planCourse;
    return course?.colorIndex ?? courseColorIndex(keyId({ subject: section.subject, number: section.number }));
  }

  function add(key: CourseKey, pinnedCRN?: string | null) {
    const target = current();
    const listed = index?.course(key);
    const chosen =
      listed && isVariableCredit(listed.minCredits, listed.maxCredits)
        ? {
            credits: defaultChosenCredits({ low: listed.minCredits, high: listed.maxCredits, creditHours: listed.defaultCredits }),
            creditLow: listed.minCredits,
            creditHigh: listed.maxCredits,
          }
        : undefined;
    updatePlan(target.id, (item) => placePlanCourse(item, key, pinnedCRN, chosen));
    setQuery("");
  }

  function run() {
    if (!index || index.catalog.term.code !== termCode || generating) return;
    const target = ensureManualPins(current(), (crn) => index.sectionByCRN(crn));
    if (target !== current()) updatePlan(target.id, () => target);
    const inputs = courseInputsFor(target.courses, {
      course: (key) => index.course(key) ?? null,
      sectionsFor: (key) => index.sectionsOf(key),
      sectionByCrn: (crn) => index.sectionByCRN(crn),
    });
    const pending: Generation = { key: generationKey(target, sort), index, outcome: null };
    setGeneration(pending);
    setPicked(0);
    setFeedback(null);
    void generateOffThread({
      courses: inputs,
      filters: target.filters,
      preferences: target.preferences ?? emptyPreferences(),
      sort,
      termLabel: termName(index.catalog.term),
    }).then((outcome) => {
      setGeneration((request) => request === pending ? { ...pending, outcome } : request);
    });
  }

  if (!index || index.catalog.term.code !== termCode) {
    return (
      <p className="text-muted">
        {catalogStatus === "building"
          ? (catalogDetail ?? "Downloading every section of this term from Banner…")
          : catalogStatus === "error"
            ? (catalogError ?? "The catalog did not load.")
            : "Loading the catalog for the schedule builder…"}
      </p>
    );
  }

  const prefs = active?.preferences ?? emptyPreferences();
  const hours = { start: user.preferences.calendarStartHour, end: user.preferences.calendarEndHour };
  const degreePlan = user.degreePlans.find((item) => item.isPrimary) ?? user.degreePlans[0] ?? null;
  const matchingSemester = degreePlan?.terms.find((term) => planTermMatches(term, index.catalog.term)) ?? null;

  // Recheck the plan inside the queued update, including a switch or edit
  // batched with the click. Never retarget a result to the newly active plan.
  function applyResult(next: SchedulePlan, text?: string, updatedDegree?: DegreePlan) {
    if (!generation?.outcome || generation.index !== index || !active) return;
    if (next === active && !updatedDegree) return;
    const updatedAt = Date.now();
    const schedule = next === active ? active : { ...next, updatedAt };
    const degree = updatedDegree && { ...updatedDegree, updatedAt };
    updateUser((prev) => {
      if (prev.preferences.selectedTermCode !== user.preferences.selectedTermCode) return prev;
      const target = prev.plans.find((item) => item.termCode === termCode && item.isPrimary)
        ?? prev.plans.find((item) => item.termCode === termCode);
      if (target !== active || generationKey(target, sort) !== generation.key) return prev;
      if (degree && (!degreePlan || !prev.degreePlans.includes(degreePlan))) return prev;
      return {
        ...prev,
        plans: prev.plans.map((item) => item === target ? schedule : item),
        degreePlans: degree
          ? prev.degreePlans.map((item) => item === degreePlan ? degree : item)
          : prev.degreePlans,
      };
    });
    if (text) setConfirmations((pending) => [...pending, { schedule, degree, text }]);
  }

  function applyWeek(week: ScheduleGenerationResult["schedules"][number]) {
    if (!index || !active || !week.rowIndices) return;
    applyResult(applyGeneratedCRNs(active, week.crns, (crn) => index.sectionByCRN(crn), week.rowIndices));
  }

  function makeOptional(rows: ScheduleRowKey[]) {
    if (!active) return;
    const courses = active.courses.map((course) => ({ ...course }));
    makeCoursesOptional(rows, courses);
    applyResult({ ...active, courses }, "Updated required courses. Generate schedules to see the new options.");
  }

  function applyScheduleMove(option: MoveOption, nextSchedule?: SchedulePlan) {
    if (!degreePlan || !active || !nextSchedule) return;
    const next = applyMoveToPlan(option.suggestion, degreePlan);
    if (JSON.stringify(next.terms) === JSON.stringify(degreePlan.terms)) {
      setGeneration(null);
      setFeedback({ planId: active.id, text: "Your degree plan changed. Check the updated suggestions." });
      return;
    }
    applyResult(nextSchedule, option.appliedText, next);
  }

  return (
    <div className="grid gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Schedule</h1>
          <p className="text-muted">{index.catalog.term ? termName(index.catalog.term) : termCode}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              const fresh = {
                id: crypto.randomUUID(),
                name: `Plan ${user.plans.filter((item) => item.termCode === termCode).length + 1}`,
                termCode,
                courses: [],
                selectedCRNs: [],
                filters: { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 },
                preferences: emptyPreferences(),
                favoriteCombinations: [] as string[][],
                isPrimary: true,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                manualPinsMigrated: true,
              };
              updateUser((prev) => ({
                ...prev,
                plans: prev.plans.map((item) => (item.termCode === termCode ? { ...item, isPrimary: false } : item)).concat(fresh),
              }));
            }}
          >
            New plan
          </Button>
        </div>
      </header>

      {user.plans.filter((item) => item.termCode === termCode).length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {user.plans
            .filter((item) => item.termCode === termCode)
            .map((item) => (
              <button
                key={item.id}
                className={`chip ${item.isPrimary ? "border-accent text-accent" : ""}`}
                type="button"
                onClick={() => updateUser((prev) => ({ ...prev, plans: prev.plans.map((plan) => (plan.termCode === termCode ? { ...plan, isPrimary: plan.id === item.id } : plan)) }))}
              >
                {item.name}
              </button>
            ))}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
        <div className="grid content-start gap-3">
          <section className="card p-4">
            <label className="label">
              Plan name
              <TextInput
                value={active?.name ?? "My schedule"}
                onChange={(event) => {
                  const target = current();
                  updatePlan(target.id, (item) => ({ ...item, name: event.target.value }));
                }}
              />
            </label>
            <label className="label mt-3">
              Add a course
              <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="CS 3000 or fundies" />
            </label>
            {hits.length ? (
              <ul className="mt-2 grid gap-1 text-sm">
                {hits.map((hit) => (
                  <li key={hit.id}>
                    <button className="w-full rounded-xl px-2 py-1 text-left hover:bg-surface-2" type="button" onClick={() => add({ subject: hit.course.subject, number: hit.course.number })}>
                      {hit.course.subject} {hit.course.number} · {hit.course.title}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {suggestions[0] ? (
              <button
                className="btn soft mt-3 w-full"
                type="button"
                onClick={() => {
                  const target = current();
                  suggestions[0]!.courses.forEach((key, index) => add(key, suggestions[0]!.crns?.[index]));
                  updatePlan(target.id, (item) => item);
                }}
              >
                Autofill {suggestions[0].title}
              </button>
            ) : null}
          </section>

          <section className="card p-4">
            <h2 className="font-semibold">Courses</h2>
            {!active?.courses.length ? <p className="mt-2 text-sm text-muted">Add a course to start a week.</p> : null}
            <ul className="mt-2 grid gap-2">
              {(active?.courses ?? []).map((course, courseIndex, rows) => {
                const listed = index.course(course.key);
                const sections = index.sectionsOf(course.key);
                const chosen = resolved?.entries[courseIndex]?.selected[0];
                const color = courseColorAt(course.colorIndex);
                return (
                  <li key={`${keyId(course.key)}-${course.pinnedCRN ?? courseIndex}`} className="rounded-2xl border border-line p-3" style={{ borderColor: color.stroke }}>
                    <div className="flex items-start justify-between gap-2">
                      <Link className="font-semibold underline" href={courseHref(termCode, course.key)}>
                        {keyId(course.key)}
                        {course.pinnedCRN ? <span className="text-muted"> · CRN {course.pinnedCRN}</span> : null}
                        {isRepeatedOpenRow(rows, courseIndex) ? <span className="text-muted"> (row {courseIndex + 1})</span> : null}
                      </Link>
                      <button className="text-sm text-muted" type="button" onClick={() => updatePlan(active!.id, (item) => removePlanEntry(item, courseIndex, index))}>
                        Remove
                      </button>
                    </div>
                    <p className="text-sm text-muted">{listed?.title}</p>
                    {courseCpsNote(sections) ? <p className="text-xs text-muted">{courseCpsNote(sections)}</p> : null}
                    {rowIsVariable(course) ? (
                      <CreditStepper
                        credits={course.credits ?? course.creditLow!}
                        low={course.creditLow!}
                        high={course.creditHigh!}
                        onChange={(value) => updateUser((prev) => setScheduleRowCredits(prev, active!.id, courseIndex, value))}
                      />
                    ) : null}
                    <label className="mt-1 flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={course.isRequired}
                        onChange={(event) => updatePlan(active!.id, (item) => ({ ...item, courses: item.courses.map((entry, index) => (index === courseIndex ? { ...entry, isRequired: event.target.checked } : entry)) }))}
                      />
                      Required
                    </label>
                    <label className="label mt-2">
                      Section
                      <select
                        className="select"
                        value={course.pinnedCRN ?? chosen?.crn ?? ""}
                        onChange={(event) => {
                          const crn = event.target.value;
                          updatePlan(active!.id, (item) => selectSectionOnPlan(item, courseIndex, crn, index));
                        }}
                      >
                        <option value="">Not chosen</option>
                        {course.pinnedCRN && !sections.some((section) => section.crn === course.pinnedCRN) ? (
                          <option value={course.pinnedCRN} disabled>CRN {course.pinnedCRN} unavailable</option>
                        ) : null}
                        {sections.map((section) => (
                          <option key={section.crn} value={section.crn}>
                            {sectionChoice(section)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {course.pinnedCRN && !chosen ? <p className="text-sm text-muted">Pinned for future searches. Omitted from this week.</p> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <div className="grid gap-4">
          <div aria-live="polite" className="contents">
            {notices.length ? (
              <div className="grid gap-2">
                {notices.map((notice) => (
                  <div key={notice.id} className={`card p-4 text-sm ${noticeSeverityClass(notice.severity)}`}>
                    <p className="font-semibold">{notice.title}</p>
                    {notice.lines.map((line, lineIndex) => (
                      <p key={lineIndex} className="mt-1">
                        {line}
                      </p>
                    ))}
                    {notice.fix && notice.fixTitle ? (
                      <Button
                        className="tiny mt-2"
                        variant="ghost"
                        type="button"
                        aria-label={`${notice.fixTitle} CRN${notice.fix.crns.length === 1 ? "" : "s"} ${notice.fix.crns.join(", ")}`}
                        onClick={() => applyNoticeFix(notice)}
                      >
                        {notice.fixTitle}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <section className="card overflow-x-auto p-3">
            <WeekCalendar
              blocks={[...blocksFromSections(selected, colorFor, termCode), ...blocksFromBlocked(prefs.blockedTimes)]}
              startHour={hours.start}
              endHour={hours.end}
              showWeekends={user.preferences.showWeekends}
            />
          </section>
          {resolved?.untimed.length ? (
            <section className="card p-4">
              <h2 className="font-semibold">Online / TBA</h2>
              <p className="text-sm text-muted">Chosen sections without a set weekly meeting time.</p>
              <ul className="mt-2 grid gap-2">
                {resolved.untimed.map(({ entry, section }) => (
                  <li key={section.crn} className="flex items-center gap-3 rounded-2xl border border-line p-3" style={{ borderColor: courseColorAt(entry.planCourse.colorIndex).stroke }}>
                    {sectionIsOnline(section) ? (
                      <Wifi className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    ) : (
                      <Clock className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    )}
                    <div>
                      <Link className="font-semibold underline" href={sectionHref(termCode, section.crn)}>
                        {keyId({ subject: section.subject, number: section.number })} · {section.sectionNumber ? `${section.classType} ${section.sectionNumber}` : section.classType}
                      </Link>
                      <p className="text-sm text-muted">{scheduleSummary(section)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" onClick={() => copyCrns(selected)}>
              Copy CRNs
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={!active || !canExport}
              title={active && !canExport ? NOTHING_TO_EXPORT_NOTICE : undefined}
              onClick={() => {
                if (!active || !canExport) return;
                const name = calendarName(active.name, termName(index.catalog.term));
                const contents = sectionsToICS(
                  selected,
                  name,
                  active.id,
                  undefined,
                  (key) => index.course(key)?.title ?? index.sectionsOf(key)[0]?.title,
                );
                downloadText(`${name}.ics`, contents, "text/calendar");
              }}
            >
              Export .ics
            </Button>
            {active && !canExport ? <p className="self-center text-sm text-muted">{NOTHING_TO_EXPORT_NOTICE}</p> : null}
            <Button type="button" variant="ghost" onClick={() => void shareImage(selected, active?.name ?? "Schedule", colorFor, hours.start, hours.end, user.preferences.showWeekends, prefs.blockedTimes)}>
              Share image
            </Button>
          </div>

          <section className="card grid gap-3 p-4">
            <h2 className="font-semibold">Generate</h2>
            <label className="label">
              Describe the week
              <TextArea value={wish} onChange={(event) => setWish(event.target.value)} placeholder="No classes before 10am, Fridays off, lunch break, prefer afternoons" />
            </label>
            <Button
              variant="soft"
              type="button"
              onClick={() => {
                const target = current();
                const read = interpretPreferences(wish, target.preferences ?? emptyPreferences());
                updatePlan(target.id, (item) => ({ ...item, preferences: read.preferences }));
                setGeneration(null);
                setFeedback({ planId: target.id, text: read.summary.join(" · ") });
              }}
            >
              Read that into preferences
            </Button>
            <div role="group" aria-label="Schedule presets" className="flex flex-wrap gap-1">
              {SCHEDULE_PRESETS.map(({ id, label, detail }) => (
                <Fragment key={id}>
                  <button
                    className="chip"
                    type="button"
                    aria-pressed={presetApplied(id, prefs)}
                    aria-describedby={`preset-${id}-detail`}
                    onClick={() => updatePlan(current().id, (item) => ({
                      ...item,
                      preferences: togglePreset(id, item.preferences ?? emptyPreferences()),
                    }))}
                  >
                    {label}
                  </button>
                  <span id={`preset-${id}-detail`} hidden>{detail}</span>
                </Fragment>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              {TIME_BANDS.map((band) => (
                <button key={band} className="chip" type="button" onClick={() => cycleBand(current().id, band)}>
                  {TIME_BAND_RANGE[band].title}: {bandPreference(prefs, band)}
                </button>
              ))}
            </div>
            <div className="grid gap-2 md:grid-cols-3">
              <label className="label">
                No earlier than
                <input className="field" type="time" value={minutesToTime(prefs.earliestStart?.minutes)} onChange={(event) => setLimit("earliestStart", event.target.value)} />
              </label>
              <label className="label">
                Done by
                <input className="field" type="time" value={minutesToTime(prefs.latestEnd?.minutes)} onChange={(event) => setLimit("latestEnd", event.target.value)} />
              </label>
              {prefs.earliestStart ? (
                <label className="label">
                  Early classes
                  <select className="select" value={prefs.earliestStart.strength} onChange={(event) => setLimitStrength("earliestStart", event.target.value as "preferred" | "required")}>
                    <option value="required">Always</option>
                    <option value="preferred">If possible</option>
                  </select>
                </label>
              ) : null}
              {prefs.latestEnd ? (
                <label className="label">
                  Late classes
                  <select className="select" value={prefs.latestEnd.strength} onChange={(event) => setLimitStrength("latestEnd", event.target.value as "preferred" | "required")}>
                    <option value="required">Always</option>
                    <option value="preferred">If possible</option>
                  </select>
                </label>
              ) : null}
              <label className="label">
                Format
                <select className="select" value={prefs.format} onChange={(event) => updatePlan(current().id, (item) => ({ ...item, preferences: { ...(item.preferences ?? emptyPreferences()), format: event.target.value as typeof prefs.format } }))}>
                  <option value="noPreference">Any format</option>
                  <option value="inPerson">In person</option>
                  <option value="hybrid">Hybrid</option>
                  <option value="online">Online</option>
                </select>
              </label>
              <label className="label">
                Seats
                <select className="select" value={prefs.seats} onChange={(event) => updatePlan(current().id, (item) => ({ ...item, preferences: { ...(item.preferences ?? emptyPreferences()), seats: event.target.value as typeof prefs.seats } }))}>
                  <option value="any">Any section</option>
                  <option value="waitlistOK">Waitlist is fine</option>
                  <option value="openOnly">Open seats only</option>
                </select>
              </label>
              <label className="label">
                Campus
                <select className="select" value={prefs.campus ?? ""} onChange={(event) => updatePlan(current().id, (item) => ({ ...item, preferences: { ...(item.preferences ?? emptyPreferences()), campus: event.target.value || null } }))}>
                  <option value="">Any campus</option>
                  {index.campusNames.map((campus) => (
                    <option key={campus}>{campus}</option>
                  ))}
                </select>
              </label>
              <label className="label">
                Sort
                <select className="select" value={sort} onChange={(event) => setSort(event.target.value as ScheduleSortOption)}>
                  <option value="best">Best match</option>
                  <option value="fewestDays">Fewest days</option>
                  <option value="latestStart">Latest start</option>
                  <option value="earliestFinish">Earliest finish</option>
                  <option value="fewestGaps">Fewest gaps</option>
                  <option value="mostSeats">Most seats</option>
                </select>
              </label>
            </div>
            <BlockedTimesEditor
              blocks={prefs.blockedTimes}
              onChange={(blockedTimes) =>
                updatePlan(current().id, (item) => ({
                  ...item,
                  preferences: { ...(item.preferences ?? emptyPreferences()), blockedTimes },
                }))
              }
            />
            <InstructorNames
              label="Prefer these professors"
              placeholder="Last, First (press Enter)"
              names={prefs.preferredInstructors}
              onChange={(preferredInstructors) =>
                updatePlan(current().id, (item) => ({
                  ...item,
                  preferences: { ...(item.preferences ?? emptyPreferences()), preferredInstructors },
                }))
              }
            />
            <InstructorNames
              label="Avoid these professors"
              placeholder="Last, First (press Enter)"
              names={prefs.avoidedInstructors}
              onChange={(avoidedInstructors) =>
                updatePlan(current().id, (item) => ({
                  ...item,
                  preferences: { ...(item.preferences ?? emptyPreferences()), avoidedInstructors },
                }))
              }
            />
            <div className="flex flex-wrap gap-1">
              {DAY_SHORT.map((label, day) => {
                const on = ((prefs.daysOff ?? 0) & (1 << day)) !== 0;
                return (
                  <button
                    key={label}
                    className={`chip ${on ? "border-accent text-accent" : ""}`}
                    type="button"
                    onClick={() =>
                      updatePlan(current().id, (item) => {
                        const base = item.preferences ?? emptyPreferences();
                        return { ...item, preferences: { ...base, daysOff: (base.daysOff ?? 0) ^ (1 << day) } };
                      })
                    }
                  >
                    {label} off
                  </button>
                );
              })}
            </div>
            <ScheduleSurveyExtras
              prefs={prefs}
              credits={schedulePreferencesContext(active ?? { courses: [] }, index)}
              onChange={(preferences) => updatePlan(current().id, (item) => ({ ...item, preferences }))}
            />
            <label className="label flex-row items-center gap-2">
              <input type="checkbox" checked={active?.filters.hideFullSections ?? false} onChange={(event) => updatePlan(current().id, (item) => ({ ...item, filters: { ...item.filters, hideFullSections: event.target.checked } }))} />
              Hide full sections
            </label>
            <Button type="button" onClick={run} disabled={generating}>
              {generating ? "Generating schedules…" : "Generate schedules"}
            </Button>
            {message ? <p className="text-sm text-muted">{message}</p> : null}
            {emptyHelp && results && results.schedules.length === 0 ? (
              <EmptyGeneration help={emptyHelp} termLabel={termName(index.catalog.term)} onOptional={makeOptional} degree={degreePlan} schedule={active} semesterID={matchingSemester?.id ?? null} index={index} onMove={applyScheduleMove} />
            ) : null}
            {results && results.schedules.length ? (
              <ScheduleOption
                schedule={results.schedules[Math.min(picked, results.schedules.length - 1)]!}
                rank={Math.min(picked, results.schedules.length - 1)}
                total={results.schedules.length}
                onPick={setPicked}
                onUse={applyWeek}
              />
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );

  function cycleBand(planId: string, band: TimeBand) {
    updatePlan(planId, (item) => {
      const base = item.preferences ?? emptyPreferences();
      const order: TimePreference[] = ["okay", "prefer", "avoid"];
      const next = order[(order.indexOf(bandPreference(base, band)) + 1) % order.length]!;
      return { ...item, preferences: setBandPreference(base, band, next) };
    });
  }

  function setLimitStrength(field: "earliestStart" | "latestEnd", strength: "preferred" | "required") {
    updatePlan(current().id, (item) => {
      const base = item.preferences ?? emptyPreferences();
      const limit = base[field];
      if (!limit) return item;
      return { ...item, preferences: { ...base, [field]: { ...limit, strength } } };
    });
  }

  function setLimit(field: "earliestStart" | "latestEnd", value: string) {
    updatePlan(current().id, (item) => {
      const base = item.preferences ?? emptyPreferences();
      const minutes = timeToMinutes(value);
      const previous = base[field];
      return { ...item, preferences: { ...base, [field]: minutes == null ? null : { minutes, strength: previous?.strength ?? "required" } } };
    });
  }
}

function ScheduleOption({
  schedule,
  rank,
  total,
  onPick,
  onUse,
}: {
  schedule: ScheduleGenerationResult["schedules"][number];
  rank: number;
  total: number;
  onPick: (index: number) => void;
  onUse: (schedule: ScheduleGenerationResult["schedules"][number]) => void;
}) {
  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <strong>
          Option {rank + 1} of {total}
        </strong>
        <span className="text-sm text-muted">
          score {Math.round(schedule.score)} · {schedule.classDays} days · {schedule.minSeats} min seats
        </span>
      </div>
      <ul className="mt-1 text-sm">
        {schedule.reasons.map((reason) => (
          <li key={reason.text} className={reason.kind === "caveat" ? "text-warn" : "text-good"}>
            {reason.text}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-sm text-muted">{schedule.sections.map((section) => `${section.subject} ${section.number} ${section.crn}`).join(" · ")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button className="tiny" type="button" onClick={() => onPick(Math.max(0, rank - 1))} disabled={rank === 0}>
          Previous
        </Button>
        <Button className="tiny" type="button" onClick={() => onPick(Math.min(total - 1, rank + 1))} disabled={rank >= total - 1}>
          Next
        </Button>
        <Button className="tiny" type="button" onClick={() => onUse(schedule)}>
          Use this week
        </Button>
        <Button className="tiny" variant="ghost" type="button" onClick={() => copyCrns(schedule.sections)}>
          Copy CRNs
        </Button>
      </div>
    </div>
  );
}

function EmptyGeneration({
  help,
  termLabel,
  onOptional,
  degree,
  schedule,
  semesterID,
  index,
  onMove,
}: {
  help: ScheduleNoResults;
  termLabel: string;
  onOptional: (rows: ScheduleRowKey[]) => void;
  degree: DegreePlan | null;
  schedule: SchedulePlan | null;
  semesterID: string | null;
  index: CatalogIndex;
  onMove: (option: MoveOption, nextSchedule?: SchedulePlan) => void;
}) {
  const helpId = useId();
  const blocking = help.blockers.allBlockingCourses.slice(0, 4);
  return (
    <div className="grid gap-3">
      {help.blockers.options.slice(0, 4).map((option, position) => {
        const detailId = `${helpId}-detail-${position}`;
        const rows = ScheduleNoResultsText.list(option.courses);
        const action = option.courses.length === 1 ? "Make optional" : "Make all optional";
        return (
          <div key={option.id} className="rounded-2xl border border-line p-3">
            <strong className="text-sm">Works without {rows}</strong>
            <p id={detailId} className="mt-1 text-sm text-muted">{ScheduleNoResultsText.detail(option, help.blockers, termLabel)}</p>
            <Button
              className="tiny mt-2"
              type="button"
              aria-label={`${action}, ${rows}`}
              aria-describedby={detailId}
              onClick={() => onOptional(option.courses)}
            >
              {action}
            </Button>
          </div>
        );
      })}
      {!degree && blocking.length ? <p className="text-sm text-muted">Import a degree plan to get suggestions for moving a course to another semester.</p> : null}
      {degree && schedule && semesterID && blocking.length ? <SemesterMoves schedule={schedule} plan={degree} termID={semesterID} blocking={blocking} index={index} onApply={onMove} /> : null}
    </div>
  );
}

function noticeSeverityClass(severity: ScheduleNotice["severity"]): string {
  if (severity === "error") return "border-bad text-bad";
  if (severity === "warning") return "border-warn text-warn";
  return "border-line text-muted";
}

function minutesToTime(minutes?: number | null): string {
  if (minutes == null) return "";
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function timeToMinutes(value: string): number | null {
  if (!value) return null;
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

async function copyCrns(sections: CourseSection[]) {
  const text = sections.map((section) => section.crn).join(", ");
  await navigator.clipboard.writeText(text);
}

const BLOCKED_PAINT = { fill: "var(--blocked-fill)", stroke: "var(--blocked-stroke)", text: "var(--blocked-ink)" };
const NAME_IDEAS = ["Club meeting", "Work", "Commute", "Team practice", "Appointment", "Study group"];

function blocksFromBlocked(blocks: BlockedTime[]) {
  const out: CalendarBlock[] = [];
  for (const block of blocks) {
    if (!blockedTimeIsValid(block) || !block.isEnabled) continue;
    for (const day of dayIndices(block.days)) {
      out.push({
        id: `${block.id}-${day}`,
        day,
        start: block.start,
        end: block.end,
        title: block.label.trim() || "Blocked",
        detail: block.strength === "preferred" ? "If I must" : "Blocked",
        colorIndex: 0,
        paint: BLOCKED_PAINT,
      });
    }
  }
  return out;
}

function BlockedTimesEditor({ blocks, onChange }: { blocks: BlockedTime[]; onChange: (next: BlockedTime[]) => void }) {
  function patch(id: string, change: Partial<BlockedTime>) {
    onChange(blocks.map((block) => (block.id === id ? { ...block, ...change } : block)));
  }
  return (
    <div className="grid gap-2">
      <div>
        <h3 className="font-semibold">Blocked times</h3>
        <p className="text-sm text-muted">Classes won’t be scheduled over these. Think club meetings, work, a commute, or practice.</p>
      </div>
      {blocks.map((block) => (
        <div key={block.id} className="grid gap-2 rounded-xl border border-line p-3">
          <TextInput aria-label="Blocked time name" value={block.label} placeholder="Name" onChange={(event) => patch(block.id, { label: event.target.value })} />
          <div className="flex flex-wrap gap-1">
            {NAME_IDEAS.map((idea) => (
              <button key={idea} className="chip" type="button" onClick={() => patch(block.id, { label: idea })}>
                {idea}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1">
            {DAY_SHORT.map((label, day) => {
              const on = (block.days & (1 << day)) !== 0;
              return (
                <button key={label} className={`chip ${on ? "border-accent text-accent" : ""}`} type="button" onClick={() => patch(block.id, { days: (block.days ^ (1 << day)) as BlockedTime["days"] })}>
                  {on ? `${label} blocked` : label}
                </button>
              );
            })}
          </div>
          {block.days === 0 ? <p className="text-sm text-warn">Choose at least one day.</p> : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="label">
              Starts
              <input
                className="field"
                type="time"
                value={minutesToTime(block.start)}
                onChange={(event) => {
                  const minutes = timeToMinutes(event.target.value);
                  if (minutes == null) return;
                  const end = block.end <= minutes ? Math.min(minutes + 60, 24 * 60 - 1) : block.end;
                  patch(block.id, { start: minutes, end });
                }}
              />
            </label>
            <label className="label">
              Ends
              <input
                className="field"
                type="time"
                value={minutesToTime(block.end)}
                onChange={(event) => {
                  const minutes = timeToMinutes(event.target.value);
                  if (minutes == null) return;
                  patch(block.id, { end: minutes });
                }}
              />
            </label>
          </div>
          {block.end <= block.start ? <p className="text-sm text-warn">It has to end after it starts.</p> : null}
          <label className="label">
            Classes during this time
            <select className="select" value={block.strength} onChange={(event) => patch(block.id, { strength: event.target.value as BlockedTime["strength"] })}>
              <option value="required">Never</option>
              <option value="preferred">If I must</option>
            </select>
          </label>
          <p className="text-sm text-muted">
            {block.strength === "required"
              ? "Sections that meet during this time are left out of your schedules."
              : "Schedules that avoid this time come first, but sections that overlap it can still show up."}
          </p>
          <label className="label flex-row items-center gap-2">
            <input type="checkbox" checked={block.isEnabled} onChange={(event) => patch(block.id, { isEnabled: event.target.checked })} />
            Use this blocked time
          </label>
          {!block.isEnabled ? <p className="text-sm text-muted">Turned off, it is kept but ignored.</p> : null}
          <Button variant="ghost" type="button" onClick={() => onChange(blocks.filter((item) => item.id !== block.id))}>
            Delete blocked time
          </Button>
        </div>
      ))}
      <Button
        variant="soft"
        type="button"
        onClick={() => onChange([...blocks, { id: newId(), label: "", days: 0, start: 17 * 60, end: 19 * 60, strength: "required", isEnabled: true }])}
      >
        Add blocked time
      </Button>
    </div>
  );
}

function InstructorNames({
  label,
  placeholder,
  names,
  onChange,
}: {
  label: string;
  placeholder: string;
  names: string[];
  onChange: (names: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <div className="grid gap-1">
      <span className="label">{label}</span>
      {names.length ? (
        <div className="flex flex-wrap gap-1">
          {names.map((name) => (
            <button key={name} className="chip" type="button" onClick={() => onChange(names.filter((item) => item !== name))}>
              {name} ×
            </button>
          ))}
        </div>
      ) : null}
      <TextInput
        aria-label={label}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const name = draft.trim();
          if (!name || names.some((item) => item.toLowerCase() === name.toLowerCase())) return;
          onChange([...names, name]);
          setDraft("");
        }}
      />
    </div>
  );
}

async function shareImage(
  sections: CourseSection[],
  title: string,
  colorFor: (section: CourseSection) => number,
  startHour: number,
  endHour: number,
  weekends: boolean,
  blocked: BlockedTime[] = [],
) {
  const days = weekends ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
  const width = 120 + days.length * 160;
  const height = 80 + (endHour - startHour) * 36;
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(2, 2);
  ctx.fillStyle = "#fffcf8";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#1c1416";
  ctx.font = "600 18px sans-serif";
  ctx.fillText(title, 16, 32);
  ctx.font = "12px sans-serif";
  ctx.fillStyle = "#6e6164";
  ctx.fillText("Term Organize · unofficial", 16, 52);
  const top = 70;
  const span = (endHour - startHour) * 60;
  days.forEach((day, column) => {
    const x = 70 + column * 160;
    ctx.fillStyle = "#6e6164";
    ctx.fillText(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]!, x, top);
  });
  for (const block of blocked) {
    if (!blockedTimeIsValid(block) || !block.isEnabled) continue;
    for (const day of dayIndices(block.days)) {
      const column = days.indexOf(day);
      if (column < 0) continue;
      const x = 70 + column * 160;
      const y = top + 8 + ((block.start - startHour * 60) / span) * ((endHour - startHour) * 36);
      const h = Math.max(18, ((block.end - block.start) / span) * ((endHour - startHour) * 36));
      ctx.fillStyle = "#6e6164";
      ctx.globalAlpha = 0.22;
      ctx.fillRect(x, y, 150, h);
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#3d3336";
      ctx.fillText(block.label.trim() || "Blocked", x + 6, y + 14);
    }
  }
  for (const section of sections) {
    const color = courseColorAt(colorFor(section));
    for (const meeting of section.meetings) {
      if (meeting.start == null || meeting.end == null) continue;
      for (let day = 0; day < 7; day++) {
        if ((meeting.days & (1 << day)) === 0) continue;
        const column = days.indexOf(day);
        if (column < 0) continue;
        const x = 70 + column * 160;
        const y = top + 8 + ((meeting.start - startHour * 60) / span) * ((endHour - startHour) * 36);
        const h = Math.max(18, ((meeting.end - meeting.start) / span) * ((endHour - startHour) * 36));
        ctx.fillStyle = color.stroke;
        ctx.globalAlpha = 0.18;
        ctx.fillRect(x, y, 150, h);
        ctx.globalAlpha = 1;
        ctx.fillStyle = color.text;
        ctx.fillText(`${section.subject} ${section.number}`, x + 6, y + 14);
        ctx.fillText(timeLabel(meeting.start), x + 6, y + 28);
      }
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title.replace(/[^\w.-]+/g, "-")}.png`;
  link.click();
  URL.revokeObjectURL(url);
}
