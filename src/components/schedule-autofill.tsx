"use client";

import { Button, Select } from "@/components/ui";
import { makePlan, useApp } from "@/lib/app-state";
import type { CatalogIndex } from "@/lib/catalog-index";
import { courseColorAt, keyId } from "@/lib/models";
import { ensureManualPins } from "@/lib/schedule/pins";
import {
  addDismissal,
  autofillNudge,
  autofillPreview,
  autofillSourceName,
  autofillSuggestions,
  courseCountLabel,
  dismissalKey,
  prepareAutofill,
} from "@/lib/schedule/plan-edits";
import type { SchedulePlan } from "@/lib/user";
import { useMemo, useRef, useState, type RefObject } from "react";

interface Props {
  index: CatalogIndex;
  onEdit: () => void;
  courseHeading: RefObject<HTMLHeadingElement | null>;
}

export function ScheduleAutofill(props: Props) {
  const { plan } = useApp();
  // Preview without creating a saved schedule. Keep its identity through the first Add.
  const [draft] = useState(() => makePlan(props.index.catalog.term.code));
  const target = plan ?? draft;
  return <PlanAutofill key={target.id} {...props} target={target} />;
}

function PlanAutofill({ index, onEdit, courseHeading, target }: Props & { target: SchedulePlan }) {
  const { user, plan, updatePlan, updateUser } = useApp();
  const [choice, setChoice] = useState<string>();
  const [change, setChange] = useState<{ before: SchedulePlan; after: SchedulePlan; addedCount: number }>();
  const addButton = useRef<HTMLButtonElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const resolved = useMemo(() => ensureManualPins(target, (crn) => index.sectionByCRN(crn)), [target, index]);
  const suggestions = useMemo(() => autofillSuggestions({
    plan: resolved, terms: [], degreePlans: user.degreePlans, schedulePlans: user.plans, index,
  }), [resolved, user.degreePlans, user.plans, index]);

  const dismissed = typeof user.preferences.dismissedAutofill === "string" ? user.preferences.dismissedAutofill : "";
  const empty = !resolved.courses.length;
  const source = empty ? autofillPreview(suggestions, choice) : autofillNudge(suggestions, target.id, dismissed);
  const preview = source && prepareAutofill(resolved, source, index);
  // A later course or section edit owns its rows. Undo must never roll it back.
  const undo = change && target.courses === change.after.courses && target.selectedCRNs === change.after.selectedCRNs
    ? change : null;
  if (!source && !undo) return null;

  function focusNextAction() {
    requestAnimationFrame(() => (addButton.current ?? courseHeading.current)?.focus());
  }

  function add() {
    if (!preview?.added.length) return;
    const after = { ...preview.next, updatedAt: Date.now() };
    if (plan) updatePlan(plan.id, () => after);
    else updateUser((prev) => ({ ...prev, plans: [...prev.plans, after] }));
    setChange({ before: target, after, addedCount: preview.added.length });
    onEdit();
    requestAnimationFrame(() => undoButton.current?.focus());
  }

  function undoAdd() {
    if (!undo) return;
    const { courses, selectedCRNs, manualPinsMigrated } = undo.before;
    updatePlan(target.id, (item) => ({ ...item, courses, selectedCRNs, manualPinsMigrated }));
    setChange(undefined);
    onEdit();
    focusNextAction();
  }

  function dismiss() {
    if (!source) return;
    const dismissedAutofill = addDismissal(dismissalKey(target.id, source), dismissed);
    updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, dismissedAutofill } }));
    focusNextAction();
  }

  return (
    <>
      {undo ? (
        <div className="card flex flex-wrap items-center justify-between gap-2 p-4 text-sm">
          <p role="status">Added {courseCountLabel(undo.addedCount)}</p>
          <button ref={undoButton} type="button" className="btn ghost scroll-mt-24" onClick={undoAdd}>Undo</button>
        </div>
      ) : null}
      {source && preview ? (
        <section className="card grid gap-3 p-4 [overflow-wrap:anywhere]" aria-label="Schedule autofill">
          <h2 className="font-semibold">
            {empty ? "Start with your planned courses" : `${preview.added.length} more ${preview.added.length === 1 ? "course" : "courses"} from ${autofillSourceName(source)}`}
          </h2>
          {empty && suggestions.length > 1 ? (
            <label className="label">
              Course source
              <Select value={source.id} onChange={(event) => setChoice(event.target.value)}>
                {suggestions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {autofillSourceName(option)}
                    {option.id !== source.id ? ` · ${option.courses.length ? courseCountLabel(option.courses.length) : "nothing to add"}` : null}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          <div className="grid gap-2 text-sm" aria-live="polite" aria-atomic="true">
            {empty ? (
              <>
                {suggestions.length === 1 ? <p>{source.title}</p> : null}
                <p className="text-balance text-muted">
                  {[source.detail, preview.added.length ? courseCountLabel(preview.added.length) : null, preview.credits].filter(Boolean).join(" · ")}
                </p>
              </>
            ) : null}
            {preview.added.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {preview.added.map(({ key, pinnedCRN, colorIndex }) => {
                  const color = courseColorAt(colorIndex);
                  return (
                    <li key={`${keyId(key)}-${pinnedCRN ?? ""}`} className="rounded-xl px-2.5 py-1 text-xs" style={{ backgroundColor: color.fill }}>
                      <span aria-hidden="true" className="mr-1.5 inline-block size-2 rounded-full" style={{ backgroundColor: color.stroke }} />
                      <strong>{keyId(key)}</strong>
                      {pinnedCRN ? ` · CRN ${pinnedCRN}` : null}
                      {empty ? ` ${index.course(key)?.title ?? ""}` : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {source.unavailable.length ? (
              <p className="text-warn">Not offered this term · {source.unavailable.map(keyId).join(", ")}</p>
            ) : null}
            {source.unavailableSections.length ? (
              <p className="text-warn">Section unavailable · {source.unavailableSections.map(({ key, crn }) => `${keyId(key)} CRN ${crn}`).join(", ")}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <button ref={addButton} type="button" className="btn grow scroll-mt-24" onClick={add} disabled={!preview.added.length}>
              {preview.added.length ? `Add ${courseCountLabel(preview.added.length)}` : "Nothing to add"}
            </button>
            {!empty ? <Button type="button" variant="ghost" onClick={dismiss}>Dismiss suggestion</Button> : null}
          </div>
        </section>
      ) : null}
    </>
  );
}
