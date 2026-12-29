"use client";

import { SemesterMoves } from "@/components/semester-moves";
import { Button } from "@/components/ui";
import type { CatalogIndex } from "@/lib/catalog-index";
import type { CourseKey } from "@/lib/models";
import type { DegreePlan } from "@/lib/requirements";
import { ScheduleNoResultsText, type ScheduleNoResults } from "@/lib/schedule/no-results";
import type { MoveOption } from "@/lib/semester-moves";

export default function EmptyGeneration({
  help,
  termLabel,
  onOptional,
  degree,
  semesterID,
  index,
  onMove,
}: {
  help: ScheduleNoResults;
  termLabel: string;
  onOptional: (keys: CourseKey[]) => void;
  degree: DegreePlan | null;
  semesterID: string | null;
  index: CatalogIndex;
  onMove: (option: MoveOption) => void;
}) {
  const blocking = help.blockers.allBlockingCourses.slice(0, 4);
  return (
    <div className="grid gap-3">
      {help.blockers.options.slice(0, 4).map((option) => (
        <div key={option.id} className="rounded-2xl border border-line p-3">
          <strong className="text-sm">Works without {ScheduleNoResultsText.list(option.courses)}</strong>
          <p className="mt-1 text-sm text-muted">{ScheduleNoResultsText.detail(option, help.blockers, termLabel)}</p>
          <Button className="tiny mt-2" type="button" onClick={() => onOptional(option.courses)}>
            {option.courses.length === 1 ? "Make optional" : "Make all optional"}
          </Button>
        </div>
      ))}
      {!degree && blocking.length ? <p className="text-sm text-muted">Import a degree plan to get suggestions for moving a course to another semester.</p> : null}
      {degree && semesterID && blocking.length ? <SemesterMoves plan={degree} termID={semesterID} blocking={blocking} index={index} onApply={onMove} /> : null}
    </div>
  );
}
