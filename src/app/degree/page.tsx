"use client";

import { courseHref } from "@/components/bits";
import { CreditStepper } from "@/components/credit-stepper";
import { setDegreeRowCredits } from "@/lib/credit-sync";
import { courseCpsNote } from "@/lib/restrictions";
import { defaultChosenCredits, importCreditWarning, isVariableCredit, rowIsVariable } from "@/lib/variable-credits";
import type { CatalogIndex } from "@/lib/catalog-index";
import { SemesterMoves } from "@/components/semester-moves";
import { Button, FileInput, Select, TextInput } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { courseUseName, degreeOpenListedCourses, ruleResults, runDegreeAudit } from "@/lib/degree/audit";
import { archivedEditions, currentEdition, parseProgramPage, parseUniversitywide, programURL, programsFromIndex, universitywideLink } from "@/lib/degree/catalog-parser";
import { equivalencesFromDeclarations } from "@/lib/equivalences";
import { matchingPlan, preparePlanImport } from "@/lib/degree/plan-import";
import { uniqueName } from "@/lib/degree/plan-edit";
import { courseAttributes } from "@/lib/degree/nupath";
import { declareEquivalence, planCourseKeys, uniquePlanKeys, unorderedPairId, type DegreeEquivalencePrompt } from "@/lib/degree/suggestions";
import { convertRenumbering, coursesToLookUpForRenumbering, likelyRenumberings, type LikelyRenumbering } from "@/lib/degree/substitutions";
import { courseCopyLabel, duplicateAddNote, duplicateAddPlace, duplicateKeys, duplicatePlanNote, duplicateRowNote, newDegreePlanDraft, planCourseFromDraft, planCourseRows, planTermMatches, prerequisiteStatus, removePlanCourseRow, termCreditTotal } from "@/lib/degree-logic";
import { degreePlanText, parseDegreePlanText, DegreeImportError } from "@/lib/degree-format";
import { downloadBytes, renderDegreePlanPDF, UnsupportedPDFCharacter } from "@/lib/degree-pdf";
import { keyId, parseCourseKey, sameKey, type CourseKey } from "@/lib/models";
import { promptsForPlan, useCourseFacts, type CourseFactsSnapshot } from "@/lib/plan-course-info";
import { applyMoveToPlan, type MoveOption } from "@/lib/semester-moves";
import { catalogYearLabel, completedCredits, concentrationName, editionBaseURL, editionsAll, estimatedEditions, plannedCredits, type CatalogProgram, type CatalogYear, type DegreePlan, type DegreePlanCourse, type DegreePlanTerm, type PlanSeason, type ProgramRequirements, type SubstitutionChange, PLAN_SEASON_SHORT } from "@/lib/requirements";
import { keepOnePrimaryDegree, newId } from "@/lib/user";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

const SEASONS: PlanSeason[] = ["fall", "spring", "summerA", "summerFull", "summerB", "winter"];

export default function DegreePage() {
  const { ready, user, updateUser, index, termCode } = useApp();
  const plan = user.degreePlans.find((item) => item.isPrimary) ?? user.degreePlans[0] ?? null;
  const newPlan = useRef<HTMLButtonElement>(null);
  const requirementsHeading = useRef<HTMLHeadingElement>(null);
  const substitutionHeading = useRef<HTMLHeadingElement>(null);
  const addSubstitution = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<{ incoming: DegreePlan; skipped: number; matchID: string } | null>(null);
  const [keepStudent, setKeepStudent] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importChoices = useRef<HTMLElement>(null);
  const fileRead = useRef(0);
  const importContext = useRef({ plans: user.degreePlans, index, termCode });
  useEffect(() => {
    importContext.current = { plans: user.degreePlans, index, termCode };
  }, [user.degreePlans, index, termCode]);
  useEffect(() => {
    if (pending) importChoices.current?.focus();
  }, [pending]);

  const [loaded, setLoaded] = useState<{ planID: string; requirements: ProgramRequirements } | null>(null);
  const requirements = plan && loaded?.planID === plan.id
    && loaded.requirements.year.startYear === plan.catalogYear
    && loaded.requirements.program.path === plan.catalogProgramPath
    ? loaded.requirements : null;
  const [programIndex, setProgramIndex] = useState<{ year: number; programs: CatalogProgram[] } | null>(null);
  const [editions, setEditions] = useState(estimatedEditions());
  const [programQuery, setProgramQuery] = useState("");
  const [loading, setLoading] = useState<string | null>(null);

  const catalogRequest = useRef<AbortController | null>(null);
  const catalogYear = plan?.catalogYear ?? editions.current.startYear;
  const programs = programIndex?.year === catalogYear ? programIndex.programs : [];
  const year: CatalogYear = { startYear: catalogYear };
  const base = editionBaseURL(editions, year);

  // Loading editions can change the default year. Only a plan switch or a manual year change clears the result.
  useEffect(() => {
    setLoading(null);
    return () => catalogRequest.current?.abort();
  }, [plan?.id]);

  async function loadCatalog(message: string, read: (signal: AbortSignal) => Promise<string | null>) {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    setLoading(message);
    try {
      const result = await read(controller.signal);
      if (!controller.signal.aborted) setLoading(result);
    } catch (error) {
      if (!controller.signal.aborted) setLoading(error instanceof Error ? error.message : "Could not load the catalog.");
    }
  }

  function selectProgram(program: CatalogProgram) {
    if (!plan) {
      setNotice("Start a degree plan before choosing a program.");
      return;
    }
    const planID = plan.id;
    void loadCatalog(`Reading ${program.title}…`, async (signal) => {
      const url = programURL(base, program.path);
      const res = await fetch("/api/catalog-site?url=" + encodeURIComponent(url), { signal });
      if (!res.ok) throw new Error("Could not read that program page.");
      const html = await res.text();
      const parsed = parseProgramPage(html, year, program);
      if (!parsed) throw new Error("That page has no course-list tables.");
      const link = universitywideLink(html);
      if (link) {
        const wide = programURL(base, link);
        const wideRes = await fetch("/api/catalog-site?url=" + encodeURIComponent(wide), { signal });
        if (wideRes.ok) parsed.universitywide = parseUniversitywide(await wideRes.text());
      }
      if (signal.aborted) return null;
      // The same plan may have been edited or reimported while the page was loading.
      updateUser((prev) => ({
        ...prev,
        degreePlans: prev.degreePlans.map((item) => {
          if (item.id !== planID || (item.catalogYear ?? editions.current.startYear) !== catalogYear) return item;
          return {
            ...item,
            catalogYear,
            catalogProgramPath: program.path,
            catalogProgramTitle: program.title,
            program: item.program || program.title,
            updatedAt: Date.now(),
          };
        }),
      }));
      setLoaded({ planID, requirements: parsed });
      return `Loaded requirements for ${program.title}.`;
    });
  }

  function save(next: DegreePlan) {
    updateUser((prev) => ({
      ...prev,
      degreePlans: prev.degreePlans.some((item) => item.id === next.id)
        ? prev.degreePlans.map((item) => (item.id === next.id ? { ...next, updatedAt: Date.now() } : item))
        : [...prev.degreePlans, { ...next, updatedAt: Date.now() }],
    }));
  }

  function createPlan() {
    setNotice(null);
    const draft = newDegreePlanDraft("My degree plan", null, user.plans, (term, key) => {
      if (!index || index.catalog.term.code !== term) return null;
      const course = index.course(key);
      return course ? catalogChoice(course) : null;
    });
    draft.isPrimary = true;
    updateUser((prev) => ({ ...prev, degreePlans: keepOnePrimaryDegree([...prev.degreePlans, draft], draft.id) }));
  }

  function importPlan(incoming: DegreePlan, skipped: number, existing?: DegreePlan) {
    const { plans, index, termCode } = importContext.current;
    const imported = preparePlanImport(incoming, existing, index && index.catalog.term.code === termCode
      ? { termCode, course: (key) => index.course(key) }
      : undefined);
    if (!existing) imported.name = uniqueName(imported.name, plans.map((item) => item.name));
    updateUser((prev) => {
      if (existing) {
        return { ...prev, degreePlans: prev.degreePlans.map((item) => item.id === existing.id ? imported : item) };
      }
      return { ...prev, degreePlans: keepOnePrimaryDegree([...prev.degreePlans, imported], imported.id) };
    });
    setPending(null);
    setNotice(`Imported ${imported.name}.` + (skipped ? ` Skipped ${skipped} lines.` : ""));
    fileInput.current?.focus();
  }

  const match = pending && user.degreePlans.find((item) => item.id === pending.matchID);

  async function onFile(file: File) {
    const read = ++fileRead.current;
    setPending(null);
    setNotice("Reading degree plan…");
    setKeepStudent(false);
    try {
      const bytes = await file.arrayBuffer();
      const header = new TextDecoder().decode(bytes.slice(0, 5));
      const isPdf = file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf" || header.startsWith("%PDF");
      const text = isPdf ? await (await import("@/lib/pdf-text")).textFromPDF(bytes) : new TextDecoder().decode(bytes);
      if (fileRead.current !== read) return;
      const parsed = parseDegreePlanText(text, undefined, keepStudent);
      const existing = matchingPlan(importContext.current.plans, parsed.plan);
      if (existing) {
        setNotice(null);
        setPending({ incoming: parsed.plan, skipped: parsed.skippedLines.length, matchID: existing.id });
      } else {
        importPlan(parsed.plan, parsed.skippedLines.length);
      }
    } catch (error) {
      if (fileRead.current !== read) return;
      setNotice(error instanceof DegreeImportError ? error.message : "Could not read that file.");
    }
  }

  const duplicates = plan ? duplicateKeys(plan) : new Set<string>();
  const coreRequest = useMemo(() => {
    if (!plan) return null;
    const declared = equivalencesFromDeclarations(plan.courseEquivalences);
    const keys = uniquePlanKeys([
      ...planCourseKeys(plan).flatMap((key) => declared.groupOf(key)),
      ...coursesToLookUpForRenumbering(plan, requirements),
    ]);
    return { keys, attributes: true, suggest: true };
  }, [plan, requirements]);
  const core = useCourseFacts(coreRequest);
  const audit = useMemo(() => {
    if (!plan || !requirements) return null;
    return runDegreeAudit(plan, requirements, core.equivalences, attributesFor(plan, index, core));
  }, [plan, requirements, index, core]);
  const listed = useMemo(() => {
    if (!plan || !audit || !index) return [] as CourseKey[];
    return degreeOpenListedCourses(audit, plan).filter((key) => index.course(key) == null);
  }, [plan, audit, index]);
  // Both lookups populate the same catalog cache. Only this browser sees the plan.
  useCourseFacts(listed.length ? { keys: listed, attributes: false, suggest: true } : null);
  const prompts = useMemo(() => plan ? promptsForPlan({
    plan, listed, facts: core, catalogTitles: requirements?.courseTitles,
  }) : null, [plan, listed, core, requirements]);
  const renumberings = useMemo(() => {
    if (!plan) return [] as LikelyRenumbering[];
    return likelyRenumberings(plan, requirements, (key) => core.isRetired(key)).filter(
      (item) => !core.dismissed.has(unorderedPairId(item.course, item.countsAs)),
    );
  }, [plan, requirements, core]);

  function confirmEquivalence(prompt: DegreeEquivalencePrompt) {
    if (!plan) return;
    const next = structuredClone(plan);
    if (!declareEquivalence(next, prompt.course, prompt.countsAs)) return;
    save(next);
    setNotice(`${keyId(prompt.course)} now counts as ${keyId(prompt.countsAs)}`);
  }

  function confirmRenumbering(item: LikelyRenumbering) {
    if (!plan) return;
    const next = structuredClone(plan);
    const change = convertRenumbering(next, item.substitution, requirements);
    if (!change) return;
    save(next);
    setNotice(change.message);
  }

  if (!ready) return <p role="status" className="text-muted">Loading degree plans…</p>;

  const visiblePrograms = programs.filter((program) => program.title.toLowerCase().includes(programQuery.toLowerCase()));

  return (
    <div className="grid gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Degree plan</h1>
          <p className="text-muted">Import the degree audit’s View Plan PDF, edit it, and check it against the academic catalog.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={newPlan} type="button" onClick={createPlan}>New plan</Button>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={keepStudent} onChange={(event) => setKeepStudent(event.target.checked)} />
            Save student name and ID with the next imported plan
          </label>
          <FileInput ref={fileInput} label="Import PDF or text" accept="application/pdf,text/plain,.pdf,.txt" onFile={onFile} />
        </div>
      </header>
      {pending ? (
        <section
          className="card grid gap-2 p-4"
          role="group"
          aria-label="Import options"
          aria-describedby="import-match"
          tabIndex={-1}
          ref={importChoices}
        >
          <p id="import-match">A plan named {pending.incoming.name} already exists for this program. Updating replaces its courses and student details, keeping requirements, substitutions and equivalences.</p>
          {pending.skipped > 0 ? <p>{pending.skipped} lines could not be read.</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => importPlan(pending.incoming, pending.skipped)}>Import as new plan</Button>
            {match && matchingPlan([match], pending.incoming) ? (
              <Button type="button" variant="ghost" onClick={() => importPlan(pending.incoming, pending.skipped, match)}>Update existing plan</Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={() => {
              setPending(null);
              setNotice("Import canceled.");
              fileInput.current?.focus();
            }}>Cancel</Button>
          </div>
        </section>
      ) : null}
      <p role="status" aria-label="Degree plan updates" className="text-sm text-muted empty:sr-only">{notice}</p>
      {user.degreePlans.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {user.degreePlans.map((item, position) => (
            <button key={item.id} className="chip" aria-pressed={item.id === plan?.id} type="button" onClick={() => updateUser((prev) => ({ ...prev, degreePlans: keepOnePrimaryDegree(prev.degreePlans, item.id) }))}>
              {item.name.trim() || `Plan ${position + 1}`}
            </button>
          ))}
        </div>
      ) : null}

      {!plan ? <p className="state text-muted">No degree plan yet. Import a View Plan PDF or start a blank one. A blank plan can pull courses from your primary schedule.</p> : null}

      {plan ? (
        <PlanEditor
          key={plan.id}
          plan={plan}
          duplicates={duplicates}
          termCode={termCode}
          onChange={save}
          onDelete={() => {
            newPlan.current?.focus();
            updateUser((prev) => ({ ...prev, degreePlans: prev.degreePlans.filter((item) => item.id !== plan.id) }));
            setNotice("Deleted the degree plan.");
          }}
          onExportText={(includeStudent) => {
            const text = degreePlanText(plan, new Date(), includeStudent);
            const blob = new Blob([text], { type: "text/plain" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `${plan.name || "degree-plan"}.txt`;
            link.click();
            URL.revokeObjectURL(url);
            setNotice("Text export started.");
          }}
          onExportPDF={async (includeStudent) => {
            try {
              const bytes = await renderDegreePlanPDF(plan, new Date(), includeStudent);
              downloadBytes(`${plan.name || "degree-plan"}.pdf`, bytes, "application/pdf");
              setNotice("PDF export started.");
            } catch (error) {
              const message = error instanceof UnsupportedPDFCharacter ? error.message : "Could not export the PDF. Try Export text instead.";
              setNotice(message + (includeStudent ? " To include student details, check the box again." : ""));
            }
          }}
          onAutofill={() => {
            const draft = newDegreePlanDraft(plan.name, plan, user.plans, (term, key) => {
              if (!index || index.catalog.term.code !== term) return null;
              const course = index.course(key);
              return course ? catalogChoice(course) : null;
            });
            save({ ...plan, terms: draft.terms, updatedAt: Date.now() });
            setNotice("Added courses from your primary schedules into matching semesters.");
          }}
          lookupPrereq={(key, termIndex, crn) => prerequisiteStatus(key, termIndex, plan, index, core.requisite, core.equivalences, crn)}
          index={index}
          prompts={prompts?.forPlanCourses ?? []}
          retiredNote={(key) => core.retiredNote(key)}
          cpsNote={(key) => courseCpsNote(index?.sectionsOf(key) ?? [])}
          onCredits={(courseId, credits) => updateUser((prev) => setDegreeRowCredits(prev, plan.id, courseId, credits))}
          onConfirmEquivalence={confirmEquivalence}
          onDismissEquivalence={(prompt) => {
            core.dismiss(prompt.course, prompt.countsAs);
          }}
          onMove={(option) => {
            const next = applyMoveToPlan(option.suggestion, plan);
            if (JSON.stringify(next.terms) === JSON.stringify(plan.terms)) {
              setNotice("Your degree plan changed. Check the updated suggestions.");
              return;
            }
            save({ ...next, updatedAt: Date.now() });
            setNotice(option.appliedText);
          }}
        />
      ) : null}

      <section className="card grid gap-3 p-5">
        <h2 ref={requirementsHeading} tabIndex={-1} className="text-xl font-semibold">Requirements</h2>
        {plan && plan.substitutions.length > 0 ? (
          <SavedSubstitutions plan={plan} onChange={save} focusTarget={requirements ? addSubstitution : requirementsHeading} />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            type="button"
            onClick={() => void loadCatalog("Loading catalog years…", async (signal) => {
              const res = await fetch("/api/catalog-site?url=" + encodeURIComponent("https://catalog.northeastern.edu/"), { signal });
              if (!res.ok) throw new Error("The catalog site did not respond.");
              const html = await res.text();
              if (signal.aborted) return null;
              const current = currentEdition(html) ?? estimatedEditions().current;
              const archived = archivedEditions(html);
              setEditions({ current, archived, fetchedAt: Date.now(), isEstimated: archived.length === 0 });
              return "Catalog years loaded.";
            })}
          >
            Load catalog years
          </Button>
          <Button
            variant="ghost"
            type="button"
            onClick={() => void loadCatalog("Loading programs…", async (signal) => {
              const url = programURL(base, "azindex/");
              const res = await fetch("/api/catalog-site?url=" + encodeURIComponent(url), { signal });
              if (!res.ok) throw new Error("Could not read the program index.");
              const html = await res.text();
              if (signal.aborted) return null;
              const programs = programsFromIndex(html);
              setProgramIndex({ year: catalogYear, programs });
              return programs.length ? null : "No programs found.";
            })}
          >
            Load programs
          </Button>
        </div>
        <p role="status" className="text-sm text-muted empty:sr-only">{loading}</p>
        <label className="label">
          Catalog year
          <Select
            value={String(catalogYear)}
            onChange={(event) => {
              if (!plan) return;
              catalogRequest.current?.abort();
              setLoading(null);
              save({ ...plan, catalogYear: Number(event.target.value) });
            }}
          >
            {editionsAll(editions).map((year) => (
              <option key={year.startYear} value={year.startYear}>
                {catalogYearLabel(year)}
              </option>
            ))}
          </Select>
        </label>
        <label className="label">
          Find a program
          <TextInput value={programQuery} onChange={(event) => setProgramQuery(event.target.value)} placeholder="Computer Science, BS" />
        </label>
        {visiblePrograms.length ? (
          <ul className="max-h-48 overflow-auto rounded-xl border border-line text-sm">
            {visiblePrograms.map((program) => (
              <li key={program.path}>
                <button
                  className="w-full rounded-lg px-2 py-1 text-left hover:bg-surface-2"
                  type="button"
                  onClick={() => selectProgram(program)}
                >
                  {program.title}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <p role="status" className="text-sm text-muted empty:sr-only">
          {!programs.length ? null : !visiblePrograms.length
            ? "No program title matches that."
            : visiblePrograms.length === programs.length
              ? `${programs.length.toLocaleString()} programs`
              : `${visiblePrograms.length.toLocaleString()} of ${programs.length.toLocaleString()} programs`}
        </p>
        {requirements ? (
          <div className="grid gap-3">
            <p className="text-sm text-muted">
              {requirements.program.title}
              {requirements.totalHours ? ` · ${requirements.totalHours} semester hours in the catalog` : ""}
            </p>
            {requirements.sections.some((section) => section.isConcentration) ? (
              <label className="label">
                Concentration
                <Select value={plan?.concentrationID ?? ""} onChange={(event) => plan && save({ ...plan, concentrationID: event.target.value || null })}>
                  <option value="">None selected</option>
                  {requirements.sections
                    .filter((section) => section.isConcentration)
                    .map((section) => (
                      <option key={section.id} value={section.id}>
                        {concentrationName(section.title) || section.title}
                      </option>
                    ))}
                </Select>
              </label>
            ) : null}
            {audit ? (
              <ul className="grid gap-2">
                <li className="text-sm text-muted">
                  {audit.completedHours} completed credits · {audit.plannedHours} planned
                  {audit.requiredHours != null ? ` · ${audit.requiredHours} required` : ""}
                </li>
                {audit.noteChecks.map((check) => (
                  <li key={check.id} className="text-sm">
                    <span className={check.status === "complete" || check.status === "waived" ? "text-good" : check.status === "missing" ? "text-bad" : "text-warn"}>{check.status}</span> {check.title}
                    {check.detail ? <span className="text-muted"> - {check.detail}</span> : null}
                  </li>
                ))}
                {ruleResults(audit).map((rule) => (
                  <li key={rule.id} className="rounded-xl border border-line p-3 text-sm">
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong>{rule.rule.label.replace(/:$/, "")}</strong>
                      <span className={rule.status === "complete" || rule.status === "waived" ? "text-good" : rule.status === "missing" ? "text-bad" : "text-warn"}>{rule.status}</span>
                    </div>
                    {rule.used.length ? <p className="text-muted">{rule.used.map((use) => courseUseName(use)).join(", ")}</p> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Open or import a plan to run the audit.</p>
            )}
            {prompts
              ? listed.flatMap((key) => {
                  const prompt = prompts.forListed(key);
                  return prompt ? [prompt] : [];
                }).filter((prompt, position, all) => all.findIndex((item) => item.id === prompt.id) === position).map((prompt) => (
                  <EquivalencePrompt
                    key={prompt.id}
                    prompt={prompt}
                    focusTarget={substitutionHeading}
                    onConfirm={confirmEquivalence}
                    onDismiss={(item) => { core.dismiss(item.course, item.countsAs); }}
                  />
                ))
              : null}
            {plan && requirements ? (
              <SubstitutionForm
                key={`${plan.id}:${catalogYear}:${requirements.program.path}`}
                headingRef={substitutionHeading}
                addButtonRef={addSubstitution}
                plan={plan}
                requirements={requirements}
                onChange={save}
                renumberings={renumberings}
                onRenumber={confirmRenumbering}
                onKeepSubstitution={(item) => {
                  core.dismiss(item.course, item.countsAs);
                }}
              />
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function PlanEditor({
  plan,
  duplicates,
  termCode,
  onChange,
  onDelete,
  onExportText,
  onExportPDF,
  onAutofill,
  lookupPrereq,
  index,
  onMove,
  prompts,
  retiredNote,
  cpsNote,
  onCredits,
  onConfirmEquivalence,
  onDismissEquivalence,
}: {
  plan: DegreePlan;
  duplicates: Set<string>;
  termCode: string;
  onChange: (plan: DegreePlan) => void;
  onDelete: () => void;
  onExportText: (includeStudent: boolean) => void;
  onExportPDF: (includeStudent: boolean) => void;
  onAutofill: () => void;
  lookupPrereq: (key: ReturnType<typeof parseCourseKey> & object, termIndex: number, crn?: string | null) => { kind: string; text?: string };
  index: CatalogIndex | null;
  onMove: (option: MoveOption) => void;
  prompts: DegreeEquivalencePrompt[];
  retiredNote: (key: CourseKey) => string | null;
  cpsNote: (key: CourseKey) => string | null;
  onCredits: (courseId: string, credits: number) => void;
  onConfirmEquivalence: (prompt: DegreeEquivalencePrompt) => void;
  onDismissEquivalence: (prompt: DegreeEquivalencePrompt) => void;
}) {
  const addSemester = useRef<HTMLButtonElement>(null);
  const addButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const [exportPlan, setExportPlan] = useState<DegreePlan | null>(null);
  const [draft, setDraft] = useState("CS 3000");
  const [addNote, setAddNote] = useState<{ id: string; text: string } | null>(null);
  const total = completedCredits(plan) + plannedCredits(plan);
  const addMessage = addNote && planCourseRows(plan).filter((course) => course.key && keyId(course.key) === addNote.id).length > 1 ? addNote.text : null;

  function exportOnce(download: (includeStudent: boolean) => void) {
    setExportPlan(null);
    download(exportPlan === plan);
  }

  function addCourse(where: "completed" | number) {
    const key = parseCourseKey(draft);
    const place = key ? duplicateAddPlace(plan, key, where) : null;
    setAddNote(key && place ? { id: keyId(key), text: duplicateAddNote(place) } : null);
    const course = planCourseFromDraft(draft, (lookupKey) => {
      if (!index) return null;
      const listed = index.course(lookupKey);
      return listed ? catalogChoice(listed) : null;
    });
    if (where === "completed") onChange({ ...plan, completed: [...plan.completed, course] });
    else onChange({ ...plan, terms: plan.terms.map((term, index) => (index === where ? { ...term, courses: [...term.courses, course] } : term)) });
  }

  function removeRow(courseId: string, listIndex: number) {
    addButtons.current[listIndex]?.focus();
    onChange(removePlanCourseRow(plan, courseId));
  }

  return (
    <section className="card grid gap-4 p-4 sm:p-5">
      <h2 className="sr-only">Edit plan</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="label">
          Plan name
          <TextInput value={plan.name} onChange={(event) => onChange({ ...plan, name: event.target.value })} />
        </label>
        <label className="label">
          Program code
          <TextInput value={plan.program ?? ""} onChange={(event) => onChange({ ...plan, program: event.target.value })} placeholder="CS-B-CSCI-BSCS" />
        </label>
      </div>
      <p role="status" className="text-sm">
        {completedCredits(plan)} completed · {plannedCredits(plan)} planned · {total} total credits
      </p>
      {duplicates.size > 0 ? <p className="text-sm text-muted">{duplicatePlanNote(duplicates.size)}</p> : null}
      <div className="flex flex-wrap gap-2">
        {plan.studentName || plan.studentID ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={exportPlan === plan} onChange={(event) => setExportPlan(event.target.checked ? plan : null)} />
            Include student name and ID in the next export
          </label>
        ) : null}
        <Button variant="ghost" type="button" onClick={() => exportOnce(onExportPDF)}>Export PDF</Button>
        <Button variant="ghost" type="button" onClick={() => exportOnce(onExportText)}>Export text</Button>
        <Button variant="soft" type="button" onClick={onAutofill}>Autofill from schedules</Button>
        <Button variant="ghost" type="button" onClick={onDelete}>Delete plan</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <TextInput aria-label="Course to add" className="max-w-xs" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="CS 2500" />
        <Button ref={(button) => { addButtons.current[0] = button; }} variant="soft" type="button" onClick={() => addCourse("completed")}>Add completed</Button>
        <Button
          ref={addSemester}
          variant="ghost"
          type="button"
          onClick={() =>
            onChange({
              ...plan,
              terms: [...plan.terms, { id: newId(), season: "fall", year: new Date().getFullYear(), courses: [] }],
            })
          }
        >
          Add semester
        </Button>
      </div>
      <p role="status" className="text-sm text-muted empty:sr-only">{addMessage}</p>
      {prompts.length ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Course equivalences</h3>
          {prompts.map((prompt) => (
            <EquivalencePrompt key={prompt.id} prompt={prompt} focusTarget={addSemester} onConfirm={onConfirmEquivalence} onDismiss={onDismissEquivalence} />
          ))}
        </div>
      ) : null}
      <div>
        <h3 className="font-semibold">Completed</h3>
        <CourseList plan={plan} courses={plan.completed} duplicates={duplicates} termCode={termCode} retiredNote={retiredNote} cpsNote={cpsNote} onCredits={onCredits} onRemoveRow={(id) => removeRow(id, 0)} onChange={(courses) => onChange({ ...plan, completed: courses })} />
      </div>
      {plan.terms.map((term, termIndex) => (
        <div key={term.id} role="group" aria-label={`Semester ${termIndex + 1}, ${PLAN_SEASON_SHORT[term.season]} ${term.year}`} className="rounded-2xl border border-line p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label={`Season for semester ${termIndex + 1}`} value={term.season} onChange={(event) => onChange({ ...plan, terms: plan.terms.map((item) => (item.id === term.id ? { ...item, season: event.target.value as PlanSeason } : item)) })}>
              {SEASONS.map((season) => (
                <option key={season} value={season}>
                  {PLAN_SEASON_SHORT[season]}
                </option>
              ))}
            </Select>
            <TextInput aria-label={`Year for semester ${termIndex + 1}`} className="max-w-28" value={String(term.year)} onChange={(event) => onChange({ ...plan, terms: plan.terms.map((item) => (item.id === term.id ? { ...item, year: Number(event.target.value) || item.year } : item)) })} />
            <span className="text-sm text-muted">{termCreditTotal(term.courses)} credits</span>
            <Button
              ref={(button) => { addButtons.current[termIndex + 1] = button; }}
              className="tiny"
              variant="ghost"
              type="button"
              aria-label={`Add course to semester ${termIndex + 1}, ${PLAN_SEASON_SHORT[term.season]} ${term.year}`}
              onClick={() => addCourse(termIndex)}
            >
              Add course
            </Button>
            <Button
              className="tiny"
              variant="ghost"
              type="button"
              aria-label={`Remove semester ${termIndex + 1}, ${PLAN_SEASON_SHORT[term.season]} ${term.year}`}
              onClick={() => {
                addSemester.current?.focus();
                onChange({ ...plan, terms: plan.terms.filter((item) => item.id !== term.id) });
              }}
            >
              Remove semester
            </Button>
          </div>
          <CourseList plan={plan} courses={term.courses} duplicates={duplicates} termName={`${PLAN_SEASON_SHORT[term.season]} ${term.year}`} termCode={termCode} retiredNote={retiredNote} cpsNote={cpsNote} onCredits={onCredits} onRemoveRow={(id) => removeRow(id, termIndex + 1)} onChange={(courses) => onChange({ ...plan, terms: plan.terms.map((item) => (item.id === term.id ? { ...item, courses } : item)) })} />
          <ul className="mt-2 text-sm">
            {term.courses.map((course) => {
              if (!course.key) return null;
              const status = lookupPrereq(course.key, termIndex, course.crn);
              if (status.kind !== "missing") return null;
              return (
                <li key={course.id} className="text-warn">
                  {keyId(course.key)} is missing {status.text}
                </li>
              );
            })}
          </ul>
          <SemesterMoves
            plan={plan}
            termID={term.id}
            blocking={blockingCourses(term, termIndex, lookupPrereq, index)}
            index={index}
            onApply={(option) => {
              addSemester.current?.focus();
              onMove(option);
            }}
          />
        </div>
      ))}
    </section>
  );
}

function blockingCourses(
  term: DegreePlanTerm,
  termIndex: number,
  lookupPrereq: (key: CourseKey, termIndex: number, crn?: string | null) => { kind: string },
  index: CatalogIndex | null,
): CourseKey[] {
  const seen = new Set<string>();
  const keys: CourseKey[] = [];
  for (const course of term.courses) {
    if (!course.key) continue;
    const missing = lookupPrereq(course.key, termIndex, course.crn).kind === "missing";
    const unoffered = index != null && planTermMatches(term, index.catalog.term) && index.sectionsOf(course.key).length === 0;
    if (!missing && !unoffered) continue;
    const id = keyId(course.key);
    if (seen.has(id)) continue;
    seen.add(id);
    keys.push(course.key);
  }
  return keys;
}

function planRows(plan: DegreePlan): { id: string; key: CourseKey; label: string }[] {
  function choices(courses: DegreePlanCourse[], place: string) {
    return courses.flatMap((course) => course.key
      ? [{ id: course.id, key: course.key, label: `${courseCopyLabel(plan, course)} · ${place} · ${course.credits} ${course.credits === 1 ? "credit" : "credits"}` }]
      : []);
  }
  return [
    ...choices(plan.completed, "completed"),
    ...plan.terms.flatMap((term) => choices(term.courses, `${PLAN_SEASON_SHORT[term.season]} ${term.year}`)),
  ];
}

function catalogChoice(course: { title: string; minCredits: number; maxCredits: number; defaultCredits?: number | null }): {
  title: string;
  credits: number;
  creditLow?: number;
  creditHigh?: number;
} {
  const bounds = { low: course.minCredits, high: course.maxCredits, creditHours: course.defaultCredits };
  if (!isVariableCredit(bounds.low, bounds.high)) return { title: course.title, credits: course.minCredits };
  return { title: course.title, credits: defaultChosenCredits(bounds), creditLow: bounds.low, creditHigh: bounds.high };
}

function CourseList({
  plan,
  courses,
  duplicates,
  termName,
  onChange,
  onRemoveRow,
  onCredits,
  termCode,
  retiredNote,
  cpsNote,
}: {
  plan: DegreePlan;
  courses: DegreePlanCourse[];
  duplicates: Set<string>;
  termName?: string;
  onChange: (courses: DegreePlanCourse[]) => void;
  onRemoveRow: (courseId: string) => void;
  onCredits: (courseId: string, credits: number) => void;
  termCode: string;
  retiredNote: (key: CourseKey) => string | null;
  cpsNote: (key: CourseKey) => string | null;
}) {
  if (!courses.length) return <p className="mt-2 text-sm text-muted">None yet.</p>;
  return (
    <ul className="mt-2 grid gap-2">
      {courses.map((course) => {
        const label = courseCopyLabel(plan, course);
        const row = `${label}, ${termName ?? "completed"}`;
        const note = course.key && duplicates.has(keyId(course.key)) ? duplicateRowNote(plan, course, termName) : null;
        const creditWarning = importCreditWarning(course);
        const warningID = creditWarning ? `credit-warning-${course.id}` : undefined;
        return (
          <li key={course.id} className="flex flex-wrap items-center gap-2 text-sm">
            {course.key ? (
              <Link className="font-semibold underline" href={courseHref(termCode, course.key)}>
                {label}
              </Link>
            ) : (
              <span className="font-semibold">{label}</span>
            )}
            {course.key && retiredNote(course.key) ? <span className="text-muted">{retiredNote(course.key)}</span> : null}
            <TextInput
              className="max-w-[220px] py-1"
              aria-label={`Title for ${row}`}
              value={course.title}
              onChange={(event) => onChange(courses.map((item) => (item.id === course.id ? { ...item, title: event.target.value } : item)))}
            />
            {rowIsVariable(course) ? (
              <CreditStepper
                courseLabel={row}
                describedBy={warningID}
                credits={course.credits}
                low={course.creditLow!}
                high={course.creditHigh!}
                onChange={(value) => onCredits(course.id, value)}
              />
            ) : (
              <TextInput
                className="max-w-20 py-1"
                aria-label={`Credits for ${row}`}
                aria-describedby={warningID}
                value={String(course.credits)}
                onChange={(event) => onChange(courses.map((item) => item.id === course.id
                  ? { ...item, credits: Number(event.target.value) || 0, creditsFromImport: undefined, creditLow: undefined, creditHigh: undefined }
                  : item))}
              />
            )}
            {creditWarning ? <p id={warningID} className="basis-full text-xs text-warn">{creditWarning}</p> : null}
            {course.key && cpsNote(course.key) ? <p className="basis-full text-xs text-muted">{cpsNote(course.key)}</p> : null}
            {note ? <p className="basis-full text-xs text-warn">{note}</p> : null}
            <button type="button" aria-label={`Remove ${row}`} className="text-muted" onClick={() => onRemoveRow(course.id)}>
              Remove
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function SavedSubstitutions({ plan, onChange, focusTarget }: {
  plan: DegreePlan;
  onChange: (plan: DegreePlan) => void;
  focusTarget: RefObject<HTMLElement | null>;
}) {
  const rows = planRows(plan);
  return (
    <div className="grid gap-2">
      <h3 className="font-semibold">Saved requirement changes</h3>
      <ul className="grid gap-2 text-sm">
        {plan.substitutions.map((item) => {
          const { change } = item;
          const copies = change.type === "countCourse" ? rows.filter((row) => sameKey(row.key, change.course)) : [];
          const name = change.type === "countCourse" ? "Count a course" : change.type === "waive" ? "Waiver" : "Petition";
          return (
            <li key={item.id} className="flex flex-wrap items-start justify-between gap-2">
              <div className="grid min-w-0 gap-1">
                <span>
                  {name} · {item.ruleTitle}
                  {change.type === "countCourse" && (
                    <> · {change.rowID
                      ? copies.find((row) => row.id === change.rowID)?.label ?? `${keyId(change.course)} (row missing)`
                      : `${keyId(change.course)} (course-wide${copies.length ? "" : ", not in plan"})`}</>
                  )}
                  {item.note ? ` · ${item.note}` : ""}
                </span>
                {change.type === "countCourse" && !change.rowID && copies.length > 0 ? (
                  <label className="label">
                    Choose a copy or let the audit use the first available one.
                    <Select
                      aria-label={`Bind ${keyId(change.course)} to a copy for ${item.ruleTitle}`}
                      value=""
                      onChange={(event) => {
                        const rowID = event.target.value;
                        if (!copies.some((row) => row.id === rowID)) return;
                        onChange({
                          ...plan,
                          substitutions: plan.substitutions.map((entry) =>
                            entry.id === item.id ? { ...entry, change: { ...change, rowID } } : entry),
                        });
                      }}
                    >
                      <option value="">Keep course-wide</option>
                      {copies.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
                    </Select>
                  </label>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={`Remove ${change.type === "countCourse" ? "substitution" : name.toLowerCase()} for ${item.ruleTitle}`}
                className="text-muted"
                onClick={() => {
                  focusTarget.current?.focus();
                  onChange({ ...plan, substitutions: plan.substitutions.filter((entry) => entry.id !== item.id) });
                }}
              >
                Remove
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SubstitutionForm({
  headingRef,
  addButtonRef,
  plan,
  requirements,
  onChange,
  renumberings,
  onRenumber,
  onKeepSubstitution,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  addButtonRef: RefObject<HTMLButtonElement | null>;
  plan: DegreePlan;
  requirements: ProgramRequirements;
  onChange: (plan: DegreePlan) => void;
  renumberings: LikelyRenumbering[];
  onRenumber: (item: LikelyRenumbering) => void;
  onKeepSubstitution: (item: LikelyRenumbering) => void;
}) {
  const rules = requirements.sections.flatMap((section) => section.groups.flatMap((group) => group.rules));
  const addEquivalence = useRef<HTMLButtonElement>(null);
  const [ruleID, setRuleID] = useState(rules[0]?.id ?? "");
  const [kind, setKind] = useState<"waive" | "countCourse" | "replace">("waive");
  const [courseText, setCourseText] = useState("");
  const [courseError, setCourseError] = useState(false);
  const courseInput = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  const [equivFrom, setEquivFrom] = useState("");
  const [equivTo, setEquivTo] = useState("");
  const rows = planRows(plan);
  const [rowID, setRowID] = useState(rows[0]?.id ?? "");

  return (
    <div className="grid gap-3 rounded-2xl border border-line p-3">
      <h3 ref={headingRef} tabIndex={-1} className="font-semibold">Substitutions, petitions, and waivers</h3>
      {renumberings.map((item) => (
        <div key={item.id} className="grid gap-1 rounded-xl border border-line p-3 text-sm">
          <strong>{item.question}</strong>
          <p className="text-muted">{item.explanation}</p>
          <div className="flex flex-wrap gap-2">
            <Button className="tiny" type="button" onClick={() => {
              headingRef.current?.focus();
              onRenumber(item);
            }}>Same course, new number</Button>
            <Button className="tiny" variant="ghost" type="button" onClick={() => {
              headingRef.current?.focus();
              onKeepSubstitution(item);
            }}>Keep as substitution</Button>
          </div>
        </div>
      ))}
      <div className="grid gap-2 md:grid-cols-2">
        <label className="label">
          Requirement
          <Select value={ruleID} onChange={(event) => setRuleID(event.target.value)}>
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.label.replace(/:$/, "")}
              </option>
            ))}
          </Select>
        </label>
        <label className="label">
          Change
          <Select value={kind} onChange={(event) => {
            setKind(event.target.value as typeof kind);
            setCourseError(false);
          }}>
            <option value="waive">Waiver</option>
            <option value="countCourse">Count a course</option>
            <option value="replace">Petition (replace the rule)</option>
          </Select>
        </label>
        {kind === "countCourse" && rows.length ? (
          <label className="label md:col-span-2">
            Plan row
            <Select value={rows.some((row) => row.id === rowID) ? rowID : rows[0]!.id} onChange={(event) => setRowID(event.target.value)}>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.label}
                </option>
              ))}
            </Select>
          </label>
        ) : kind === "countCourse" ? (
          <div className="grid gap-1 md:col-span-2">
            <label className="label">
              Course code (course-wide)
              <input
                className="field"
                ref={courseInput}
                value={courseText}
                placeholder="CS 4973"
                aria-invalid={courseError || undefined}
                aria-describedby={courseError ? "substitution-course-error" : undefined}
                onChange={(event) => {
                  setCourseText(event.target.value);
                  if (parseCourseKey(event.target.value.trim())) setCourseError(false);
                }}
              />
            </label>
            {courseError && (
              <p id="substitution-course-error" role="alert" className="text-sm text-bad">
                Enter one course code with a subject and number, for example CS 4973.
              </p>
            )}
          </div>
        ) : kind === "replace" ? (
          <label className="label md:col-span-2">
            Courses
            <TextInput value={courseText} onChange={(event) => setCourseText(event.target.value)} placeholder="CS 2500, CS 2510" />
          </label>
        ) : null}
        <label className="label md:col-span-2">
          Note
          <TextInput value={note} onChange={(event) => setNote(event.target.value)} placeholder="Approved by the advisor" />
        </label>
      </div>
      <Button
        ref={addButtonRef}
        variant="soft"
        type="button"
        onClick={() => {
          const rule = rules.find((item) => item.id === ruleID);
          if (!rule) return;
          let change: SubstitutionChange;
          if (kind === "countCourse") {
            const selected = rows.find((row) => row.id === rowID) ?? rows[0];
            const course = selected?.key ?? parseCourseKey(courseText.trim());
            if (!course) {
              setCourseError(true);
              courseInput.current?.focus();
              return;
            }
            change = { type: kind, course, rowID: selected?.id };
          } else if (kind === "replace") {
            const keys = courseText.split(/[,;\n]/).flatMap((part) => {
              const key = parseCourseKey(part.trim());
              return key ? [key] : [];
            });
            change = { type: kind, replacement: { courses: keys, count: keys.length || 1, hours: null } };
          } else {
            change = { type: kind };
          }
          onChange({
            ...plan,
            substitutions: [
              ...plan.substitutions,
              { id: newId(), ruleID: rule.id, ruleTitle: rule.label, change, note, createdAt: Date.now() },
            ],
          });
          setNote("");
          setCourseText("");
          setCourseError(false);
        }}
      >
        Add to the plan
      </Button>
      <h3 className="font-semibold">Equivalences</h3>
      <p className="text-sm text-muted">A renumbered course can count as the one in the catalog. Older terms use the same declaration when the snapshot does not list both numbers.</p>
      <div className="flex flex-wrap gap-2">
        <TextInput aria-label="Original course" className="max-w-[140px]" value={equivFrom} onChange={(event) => setEquivFrom(event.target.value)} placeholder="CS 2500" />
        <span className="self-center text-sm">counts as</span>
        <TextInput aria-label="Equivalent course" className="max-w-[140px]" value={equivTo} onChange={(event) => setEquivTo(event.target.value)} placeholder="CS 2510" />
        <Button
          ref={addEquivalence}
          variant="ghost"
          type="button"
          onClick={() => {
            const course = parseCourseKey(equivFrom);
            const countsAs = parseCourseKey(equivTo);
            if (!course || !countsAs) return;
            onChange({ ...plan, courseEquivalences: [...plan.courseEquivalences, { id: newId(), course, countsAs, note: "" }] });
            setEquivFrom("");
            setEquivTo("");
          }}
        >
          Add equivalence
        </Button>
      </div>
      <ul className="text-sm">
        {plan.courseEquivalences.map((item) => (
          <li key={item.id}>
            {keyId(item.course)} counts as {keyId(item.countsAs)}{" "}
            <button
              type="button"
              aria-label={`Remove equivalence for ${keyId(item.course)} and ${keyId(item.countsAs)}`}
              className="text-muted"
              onClick={() => {
                addEquivalence.current?.focus();
                onChange({ ...plan, courseEquivalences: plan.courseEquivalences.filter((entry) => entry.id !== item.id) });
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EquivalencePrompt({
  prompt,
  focusTarget,
  onConfirm,
  onDismiss,
}: {
  prompt: DegreeEquivalencePrompt;
  focusTarget: RefObject<HTMLElement | null>;
  onConfirm: (prompt: DegreeEquivalencePrompt) => void;
  onDismiss: (prompt: DegreeEquivalencePrompt) => void;
}) {
  function respond(action: (prompt: DegreeEquivalencePrompt) => void) {
    focusTarget.current?.focus();
    action(prompt);
  }

  return (
    <div className="grid gap-1 rounded-xl border border-line p-3 text-sm">
      <strong>{prompt.question}</strong>
      {prompt.evidence ? <p className="text-muted">{prompt.evidence}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button className="tiny" type="button" onClick={() => respond(onConfirm)} aria-label={`Confirm that ${keyId(prompt.course)} counts as ${keyId(prompt.countsAs)}`}>
          Confirm
        </Button>
        <Button className="tiny" variant="ghost" type="button" onClick={() => respond(onDismiss)} aria-label={`Dismiss suggestion for ${keyId(prompt.course)} and ${keyId(prompt.countsAs)}`}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

function attributesFor(plan: DegreePlan, index: CatalogIndex | null, facts: CourseFactsSnapshot) {
  const table: Record<string, string[]> = {};
  const loading: string[] = [];
  const planIds = new Set(planCourseKeys(plan).map((key) => keyId(key)));
  const wanted = new Set<string>(planIds);
  const known = facts.equivalences.merging(equivalencesFromDeclarations(plan.courseEquivalences));
  for (const key of planCourseKeys(plan)) {
    for (const other of known.groupOf(key)) wanted.add(keyId(other));
  }
  for (const id of wanted) {
    const key = parseCourseKey(id);
    if (!key) continue;
    const remote = facts.attribute(key);
    if (remote?.type === "found") {
      table[id] = remote.codes ?? [];
      continue;
    }
    if (index && index.sectionsOf(key).length > 0) {
      table[id] = index.course(key)?.attributes ?? [];
      continue;
    }
    const infoState = facts.state(key);
    if (planIds.has(id) && (infoState === "loading" || infoState === "unknown")) loading.push(id);
  }
  return courseAttributes(table, loading);
}
