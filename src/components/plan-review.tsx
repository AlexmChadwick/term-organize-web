"use client";

import { useEffect, useState } from "react";
import { Button, Modal } from "./ui";
import { semesterName, type SemesterReport } from "@/lib/degree/feasibility";
import { useReviewExpiry, type usePlanReview } from "@/lib/degree/plan-review";
import { applyChanges, type Change, type SearchResult } from "@/lib/degree/reorganization";
import { courseCopyLabel } from "@/lib/degree-logic";
import { termCredits, type DegreePlan, type DegreePlanTerm } from "@/lib/requirements";

type Review = ReturnType<typeof usePlanReview>;

export function SemesterFeedback({ report, pending }: { report?: SemesterReport; pending: boolean }) {
  if (!report) return null;
  return (
    <div className="mt-2 grid gap-1 text-sm">
      {report.problems.map((problem, i) => <p key={i} className="text-warn">{problem.text}</p>)}
      {report.incomplete ? <p className="text-muted">Too many section combinations to verify meeting times.</p> : null}
      {!pending && report.source === "unknown" ? (
        <p className="text-muted">Some offerings are unknown. Meeting times are unavailable for this semester.</p>
      ) : null}
    </div>
  );
}

export function PlanReview({ plan, review, onChange }: {
  plan: DegreePlan;
  review: Review;
  onChange: (plan: DegreePlan) => void;
}) {
  const [open, setOpen] = useState(false);
  const [applied, setApplied] = useState<DegreePlan["terms"] | null>(null);
  const { reports, warning, pending, milestone } = review;
  if (!reports.length && !milestone) return null;
  return (
    <section aria-label="Semester checks" className="grid gap-2 rounded-2xl border border-line bg-surface-2/40 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="status">
          <h3 className={warning ? "font-semibold text-warn" : "font-semibold"}>
            {warning ?? (pending && reports.length ? "Checking upcoming semesters…" : milestone?.summaryLine ?? "Semester checks")}
          </h3>
          {applied === plan.terms ? <p>Updated your degree plan. Saved schedules are unchanged.</p> : null}
        </div>
        {reports.length ? (
          <Modal open={open} onOpenChange={setOpen} title="Reorganize plan"
            trigger={<button type="button" className="btn soft" disabled={pending}>Reorganize plan</button>}>
            {open && (pending ? <p role="status">Checking upcoming semesters…</p> : (
              <ProposalLoader key={review.now} plan={plan} search={review.search} refresh={review.refresh} onApply={(next) => {
                onChange(next);
                setApplied(next.terms);
                setOpen(false);
              }} />
            ))}
          </Modal>
        ) : null}
      </div>
      {reports.length ? (
        <p className="text-muted">
          Stored catalogs are checked for a conflict-free combination of sections, regardless of pins or seats.
          {reports.some((r) => r.source !== "catalog") ? " Other semesters use recent offerings to predict availability." : ""}
          {pending && warning ? " Checks are still running." : ""}
          {!review.hasRequirements ? " Load a program to check requirements and consider replacements." : ""}
        </p>
      ) : null}
    </section>
  );
}

const messages = {
  unchanged: "No changes suggested by the available data.",
  unavailable: "No arrangement found. Try adding a semester or reviewing the courses with missing prerequisites.",
  limit: "The search reached its limit. Try a smaller plan or review the individual semester warnings.",
  invalid: "Check for duplicate semesters, repeated row IDs or invalid years before reorganizing.",
  error: "The search could not finish. Close this window and try again.",
};

type Answer = SearchResult | { kind: "error" };

function ProposalLoader({ plan, search, refresh, onApply }: {
  plan: DegreePlan;
  search: Review["search"];
  refresh: Review["refresh"];
  onApply: (next: DegreePlan) => void;
}) {
  const [answer, setAnswer] = useState<{ search: Review["search"]; result: Answer } | null>(null);
  useEffect(() => {
    let stopped = false;
    let worker: Worker | undefined;
    let timer: number | undefined;
    function finish(result: Answer) {
      if (!stopped) setAnswer({ search, result });
      stop();
    }
    function stop() {
      stopped = true;
      window.clearTimeout(timer);
      worker?.terminate();
    }
    void search().then((input) => {
      if (stopped) return;
      worker = new Worker(new URL("../lib/degree/reorganization.worker.ts", import.meta.url));
      worker.onmessage = (event: MessageEvent<SearchResult>) => finish(event.data);
      worker.onerror = () => finish({ kind: "error" });
      timer = window.setTimeout(() => finish({ kind: "limit" }), 15_000);
      worker.postMessage(input);
    }).catch(() => finish({ kind: "error" }));
    return stop;
  }, [search]);

  const result = answer?.search === search ? answer.result : null;
  // Added sessions can close before the next boundary in the original plan.
  const deadline = result?.kind === "proposal" ? result.validUntil : Infinity;
  useReviewExpiry(deadline, refresh);
  if (!result) return <p role="status">Looking for a way to keep your finish date…</p>;
  if (result.kind !== "proposal") return <p role="status">{messages[result.kind]}</p>;
  return <ProposalReview plan={plan} proposal={result} onApply={(preview) => {
    // A click can beat a delayed timer. Require review of the new proposal.
    if (Date.now() >= deadline) refresh();
    else onApply(preview);
  }} />;
}

function headline(plan: DegreePlan, { row, from, to, replacement }: Change) {
  const name = courseCopyLabel(plan, row);
  const code = row.crn ? `${name} (CRN ${row.crn})` : name;
  return replacement ? `Replace ${code} with ${replacement.row.label} in ${semesterName(to)}`
    : `Move ${code} from ${semesterName(from)} to ${semesterName(to)}`;
}

function TermList({ plan, term, title }: { plan: DegreePlan; term?: DegreePlanTerm; title: string }) {
  return (
    <div className="min-w-0 break-words">
      <p className="text-muted">{title} · {term ? termCredits(term) : 0} credits</p>
      {term?.courses.length ? term.courses.map((row) => (
        <p key={row.id}>{courseCopyLabel(plan, row)}{row.crn ? ` (${row.crn})` : ""}</p>
      )) : <p>No courses</p>}
    </div>
  );
}

function ProposalReview({ proposal, plan, onApply }: {
  proposal: Extract<SearchResult, { kind: "proposal" }>;
  plan: DegreePlan;
  onApply: (next: DegreePlan) => void;
}) {
  const { changes, outcome, delay, uncertain } = proposal;
  const [selected, setSelected] = useState(() => new Set(changes.map((change) => change.row.id)));
  const kept = changes.filter((change) => selected.has(change.row.id));
  const preview = applyChanges(plan, kept);
  const changed = new Set(kept.flatMap((change) => [change.from.id, change.to.id]));
  const all = kept.length === changes.length;
  return (
    <div className="grid gap-4 text-sm">
      <div role="status">
        {all ? (
          <>
            <p className={proposal.delayed ? "font-semibold text-warn" : "font-semibold"}>{outcome}</p>
            {delay ? <p>{delay}</p> : null}
          </>
        ) : <p className="text-warn">Only the full proposal was checked. Partial changes may leave conflicts or affect your finish date.</p>}
        {uncertain.length ? <p className="mt-1 text-muted">Some offerings or requisites are unknown for {uncertain.join(", ")}.</p> : null}
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-1 font-semibold">Changes</legend>
        {changes.map((change) => (
          <label key={change.row.id} className="flex cursor-pointer items-start gap-2">
            <input className="mt-1" type="checkbox" checked={selected.has(change.row.id)}
              onChange={(event) => {
                const next = new Set(selected);
                if (event.target.checked) next.add(change.row.id);
                else next.delete(change.row.id);
                setSelected(next);
              }} />
            <span>
              <strong>{headline(plan, change)}</strong>
              <span className="block text-muted">{change.reason}</span>
              {change.row.crn ? <span className="block text-warn">Clears the original section pin.</span> : null}
            </span>
          </label>
        ))}
      </fieldset>
      {preview.terms.filter((term) => changed.has(term.id)).map((term) => (
        <section key={term.id} aria-label={semesterName(term)} className="rounded-xl border border-line p-3">
          <h3 className="mb-1 font-semibold">{semesterName(term)}</h3>
          <div className="grid grid-cols-2 gap-3">
            <TermList plan={plan} title="Now" term={plan.terms.find((old) => old.id === term.id)} />
            <TermList plan={plan} title="After" term={term} />
          </div>
        </section>
      ))}
      <p className="text-muted">Accepting changes updates only this degree plan. Saved schedules stay the same.</p>
      <Button type="button" disabled={!kept.length || preview === plan} onClick={() => onApply(preview)}>
        {all ? "Accept all" : `Accept ${kept.length}`}
      </Button>
    </div>
  );
}
