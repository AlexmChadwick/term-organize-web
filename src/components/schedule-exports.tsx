"use client";

import { useMemo, useState } from "react";
import { Button, TextArea } from "@/components/ui";
import type { CatalogIndex } from "@/lib/catalog-index";
import {
  calendarName, downloadText, exportableEventCount, NOTHING_TO_EXPORT_NOTICE, scheduleFileName, sectionsToICS,
} from "@/lib/ics";
import { termName, type CourseSection } from "@/lib/models";
import { registrationText, shareImage } from "@/lib/schedule/export";
import type { ResolvedPlan } from "@/lib/schedule/plan-edits";

type ExportSource = { resolved: ResolvedPlan | null; index: CatalogIndex } | { sections: CourseSection[] };
type Action = "copy" | "calendar" | "image";

const failures = {
  copy: "Could not access the clipboard. Select and copy the CRNs below.",
  calendar: "Could not download the calendar. Check your browser's download settings and try again.",
  image: "Could not create the schedule image. Try again or save a screenshot of the week.",
};

export function ScheduleExports(source: ExportSource) {
  const resolved = "resolved" in source ? source.resolved : null;
  const sections = "sections" in source ? source.sections : resolved?.selectedSections ?? [];
  const crns = registrationText(sections);
  const canExport = useMemo(() => !!resolved && exportableEventCount(resolved.selectedSections) > 0, [resolved]);
  const notice = sections.length ? "Calendar export needs a dated weekly meeting or final exam." : NOTHING_TO_EXPORT_NOTICE;
  const [feedback, setFeedback] = useState<{ crns: string; message: string; manual?: boolean } | null>(null);

  async function run(action: Action) {
    setFeedback(null);
    try {
      if (action === "copy") {
        await navigator.clipboard.writeText(crns);
        setFeedback({ crns, message: "CRNs copied." });
        return;
      }
      if (!resolved || !("index" in source)) return;
      const { index } = source;
      if (action === "image") {
        const downloaded = await shareImage(resolved, index.catalog.term);
        if (!downloaded) setFeedback({ crns, message: failures.image });
        return;
      }
      const name = calendarName(resolved.plan.name, termName(index.catalog.term));
      const contents = sectionsToICS(
        sections, name, resolved.plan.id, undefined,
        (key) => index.course(key)?.title ?? index.sectionsOf(key)[0]?.title,
      );
      downloadText(scheduleFileName(name, "ics"), contents, "text/calendar");
    } catch {
      setFeedback({ crns, message: failures[action], manual: action === "copy" });
    }
  }

  const current = feedback?.crns === crns ? feedback : null;
  return (
    <>
      <Button
        type="button"
        className={"sections" in source ? "tiny" : undefined}
        variant="ghost"
        disabled={!sections.length}
        onClick={() => run("copy")}
      >
        Copy CRNs
      </Button>
      {"resolved" in source ? (
        <>
          <Button
            type="button"
            variant="ghost"
            disabled={!canExport}
            title={resolved && !canExport ? notice : undefined}
            onClick={() => run("calendar")}
          >
            Export .ics
          </Button>
          {resolved && !canExport ? <p className="self-center text-sm text-muted">{notice}</p> : null}
          <Button type="button" variant="ghost" disabled={!sections.length} onClick={() => run("image")}>
            Share image
          </Button>
        </>
      ) : null}
      <p role="status" className="basis-full text-sm empty:sr-only">{current?.message}</p>
      {current?.manual ? (
        <TextArea
          aria-label="Registration CRNs"
          readOnly
          rows={Math.min(8, sections.length)}
          value={crns}
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
    </>
  );
}
