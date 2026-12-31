import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import Link from "next/link";
import { courseHref } from "@/components/bits";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import type { RoomBooking, RoomSchedule } from "@/lib/catalog-index";
import { DAY_FULL, courseColorForCode, dayHas, keyId, timeLabel } from "@/lib/models";
import {
  bookingsOn, FIRST_CLASS_MINUTE, freeStretches, isShortSession, isWithinClassHours, LAST_CLASS_MINUTE,
  roomDaySchedule, roomStatusDetail, roomStatusSummary, statusAt, type RoomMoment,
} from "@/lib/rooms";
import { followUpNote } from "@/lib/shell-support";
import { RoomTrack, statusColor, TimeAxis } from "./room-list";

interface RoomDetailsProps {
  room: RoomSchedule;
  moment: RoomMoment;
  live: boolean;
  when: string;
  warning: string | null;
  close: () => void;
  restoreFocus: () => void;
}

export function RoomDetails({ room, moment, live, when, warning, close, restoreFocus }: RoomDetailsProps) {
  const { user } = useApp();
  const [week, setWeek] = useState(false);
  const day = bookingsOn(room, moment.weekday, moment.date);
  const status = statusAt(day, moment.minutes);
  const gaps = freeStretches(day, FIRST_CLASS_MINUTE, LAST_CLASS_MINUTE);
  const days = [1, 2, 3, 4, 5, 6, 0].filter((d) =>
    (d >= 1 && d <= 5) || user.preferences.showWeekends || room.bookings.some((b) => dayHas(b.days, d)),
  );
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[70] flex max-h-[90dvh] w-[min(760px,calc(100%-24px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-card border border-line bg-surface shadow-2xl"
          onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
        >
          <div className="flex items-start justify-between gap-2 border-b border-line p-4">
            <div>
              <Dialog.Title className="text-xl font-semibold">{room.label}</Dialog.Title>
              <Dialog.Description className="text-sm text-muted">{room.buildingName} · {when}</Dialog.Description>
            </div>
            <Dialog.Close className="btn ghost tiny">Close</Dialog.Close>
          </div>
          <div className="grid gap-4 overflow-y-auto p-4">
            <div>
              <div role="status">
                <p className={`text-lg font-semibold ${statusColor(status, moment)}`}>
                  {status.kind === "busy" && status.until > status.booking.end ? roomStatusSummary(status) : roomStatusDetail(status)}
                </p>
                <p className="text-sm">{!live && status.kind === "free" && status.until == null
                  ? "No more classes that day." : followUpNote(status, day)}</p>
              </div>
              {warning && <p className="mt-1 text-sm text-warn">{warning}</p>}
              {!isWithinClassHours(moment) && <p className="mt-1 text-sm text-warn">Outside regular class hours, most buildings are locked.</p>}
            </div>
            <div role="group" aria-label="Room schedule" className="flex gap-2">
              <Button variant={week ? "ghost" : "solid"} aria-pressed={!week} onClick={() => setWeek(false)}>Day</Button>
              <Button variant={week ? "solid" : "ghost"} aria-pressed={week} onClick={() => setWeek(true)}>Week</Button>
            </div>
            {week ? (
              <>
                <p className="text-sm text-muted">All meetings this term, including short sessions. Classes on different dates can share a time.</p>
                {days.map((weekday) => (
                  <ScheduleDay key={weekday} bookings={roomDaySchedule(room, weekday)} weekday={weekday} />
                ))}
              </>
            ) : (
              <>
                <ScheduleDay bookings={day} weekday={moment.weekday} moment={moment} live={live} />
                <section>
                  <h3 className="font-semibold">Free during class hours</h3>
                  {gaps.length ? (
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {gaps.map(([from, to]) => <li className="chip" key={from}>{timeLabel(from)} to {timeLabel(to)}</li>)}
                    </ul>
                  ) : <p className="text-sm text-muted">No openings between 7 AM and 10 PM.</p>}
                </section>
              </>
            )}
            <p className="text-xs text-muted">Campus local time · Based on scheduled classes only. Rooms may be locked or reserved.</p>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ScheduleDay({ bookings, weekday, moment, live }: {
  bookings: RoomBooking[];
  weekday: number;
  moment?: RoomMoment;
  live?: boolean;
}) {
  const { index, termCode } = useApp();
  return (
    <section aria-label={DAY_FULL[weekday]}>
      <h3 className="font-semibold">{DAY_FULL[weekday]}</h3>
      {bookings.length ? (
        <>
          <div className="mb-1 mt-2">
            <RoomTrack bookings={bookings} moment={moment} />
            <TimeAxis />
          </div>
          <ul className="divide-y divide-line">
            {bookings.map((booking, position) => {
              const section = index?.sectionByCRN(booking.crn);
              const title = section?.title.trim() || index?.course(booking.course)?.title;
              const code = keyId(booking.course);
              const current = moment && booking.start <= moment.minutes && moment.minutes < booking.end;
              const past = moment && booking.end <= moment.minutes;
              return (
                <li key={`${booking.crn}-${position}`}>
                  <Link href={courseHref(termCode, booking.course)} prefetch={false}
                    className="flex flex-wrap justify-between gap-x-2 rounded-lg py-2 text-sm hover:bg-surface-2">
                    <span>
                      <span className="mr-2 inline-block size-2 rounded-full" style={{ background: courseColorForCode(code).stroke }} />
                      <strong className="underline">{code}</strong> {section?.classType}
                      {isShortSession(booking) && <span className="ml-2 chip">Short session</span>}
                      <span className={past ? "block text-muted" : "block"}>{title}</span>
                      {!moment && booking.startDate && booking.endDate && (
                        <span className="block text-xs text-muted">{booking.startDate} to {booking.endDate}</span>
                      )}
                    </span>
                    <span className="tabular-nums">
                      {timeLabel(booking.start)} to {timeLabel(booking.end)}
                      {current && <strong className="block text-bad">{live ? "In progress" : "At this time"}</strong>}
                      {past && <span className="block text-xs text-muted">{live ? "Finished" : "Earlier"}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      ) : <p className="text-sm text-muted">No classes scheduled.</p>}
    </section>
  );
}
