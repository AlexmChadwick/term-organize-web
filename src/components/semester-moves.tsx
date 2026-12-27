"use client";

import { Button } from "@/components/ui";
import type { CatalogIndex } from "@/lib/catalog-index";
import { loadCourseFacts, snapshotCourseFacts, withTimeout } from "@/lib/plan-course-info";
import { loadSemesterMoves, previewScheduleMove, type MoveOption } from "@/lib/semester-moves";
import type { CourseKey } from "@/lib/models";
import { keyId } from "@/lib/models";
import type { DegreePlan } from "@/lib/requirements";
import type { SchedulePlan } from "@/lib/user";
import { useEffect, useId, useState } from "react";

export function SemesterMoves({
  plan,
  termID,
  blocking,
  index,
  schedule,
  onApply,
}: {
  plan: DegreePlan;
  termID: string;
  blocking: readonly CourseKey[];
  index: CatalogIndex | null;
  schedule?: SchedulePlan;
  onApply: (option: MoveOption, nextSchedule?: SchedulePlan) => void;
}) {
  const [phase, setPhase] = useState<"loading" | "ready">("loading");
  const [options, setOptions] = useState<MoveOption[]>([]);
  const [historyKnown, setHistoryKnown] = useState(true);
  const movesId = useId();
  const blockingKey = blocking.map((key) => keyId(key)).join("|");

  useEffect(() => {
    if (!blockingKey) return;
    let cancelled = false;
    setPhase("loading");
    const keys = [
      ...blocking,
      ...plan.completed.flatMap((course) => (course.key ? [course.key] : [])),
      ...plan.terms.flatMap((term) => term.courses.flatMap((course) => (course.key ? [course.key] : []))),
    ];
    const factsPromise = withTimeout(loadCourseFacts({ keys, attributes: false, suggest: false, plan }), 30_000, snapshotCourseFacts());
    void loadSemesterMoves({
      plan,
      termID,
      blocking,
      prerequisites: factsPromise.then((facts) => (key) => {
        const course = index?.course(key);
        if (course?.detailsLoaded) return course.prereqs ?? null;
        return facts.requisite(key);
      }),
      equivalences: factsPromise.then((facts) => facts.equivalences),
    }).then((result) => {
      if (cancelled) return;
      setOptions(result.options);
      setHistoryKnown(result.historyKnown);
      setPhase("ready");
    });
    return () => {
      cancelled = true;
    };
    // The blocking list and the plan's revision identify a new question. The plan object is read once per question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockingKey, termID, plan.updatedAt, index]);

  if (!blocking.length) return null;
  if (phase === "ready" && options.length === 0) return null;

  return (
    <section className="mt-3 grid gap-2 rounded-2xl border border-line bg-surface-2/40 p-3" aria-label="Rearrange your degree plan">
      <h3 className="text-sm font-semibold">Rearrange your degree plan</h3>
      {phase === "loading" ? <p className="text-sm text-muted">Checking when these courses are usually offered…</p> : null}
      {phase === "ready" && options.map((option, position) => {
        const preview = schedule && index ? previewScheduleMove(schedule, option, (key) => index.sectionsOf(key)) : null;
        const id = `${movesId}-move-${position}`;
        const action = preview && preview.next === schedule ? "Apply to degree plan only" : "Apply to degree plan";
        return (
          <article key={`${option.id}-${position}`} className="grid gap-1">
            <strong id={`${id}-title`} className="text-sm">{option.title}</strong>
            <ul id={`${id}-reasons`} className="text-sm text-muted">
              {option.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
              {option.addsSemester ? <li className="text-warn">Adds a semester to your degree plan</li> : null}
            </ul>
            {preview ? (
              <div id={`${id}-effect`} className="text-sm">
                {preview.warnings.map((warning) => <p className="text-warn" key={warning}>{warning}</p>)}
                <p>{preview.effect}</p>
              </div>
            ) : null}
            <Button
              className="tiny justify-self-start"
              type="button"
              aria-label={`${action}, option ${position + 1}`}
              aria-describedby={`${id}-title ${id}-reasons${preview ? ` ${id}-effect` : ""}`}
              onClick={() => onApply(option, preview?.next)}
            >
              {action}
            </Button>
          </article>
        );
      })}
      {phase === "ready" ? (
        <p className="text-xs text-muted">
          {historyKnown
            ? "Based on when these courses have been offered before."
            : "Couldn’t check when these courses are usually offered, so the suggestions can’t take that into account."}
        </p>
      ) : null}
    </section>
  );
}
