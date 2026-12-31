import { courseHref } from "@/components/bits";
import { useApp } from "@/lib/app-state";
import type { RoomBooking } from "@/lib/catalog-index";
import { hourAxisLabel, keyId, timeLabel } from "@/lib/models";
import {
  bookingsOn, FIRST_CLASS_MINUTE, freeRoomCounts, freeStretches, isFreeOnlyBriefly, isWithinClassHours,
  LAST_CLASS_MINUTE, minutesRemaining, momentLabel, roomRows, roomStatusSummary, type RoomMoment, type RoomStatus, type roomOverview,
} from "@/lib/rooms";
import { freeSummary, hourLabel } from "@/lib/shell-support";
import Link from "next/link";
import { useMemo, type ReactNode } from "react";

interface ListProps {
  overview: ReturnType<typeof roomOverview>;
  mixed: boolean;
  inspect: (id: string, button: HTMLButtonElement) => void;
}

export function statusColor(status: RoomStatus, moment: RoomMoment) {
  if (status.kind === "busy") return "text-bad";
  return isFreeOnlyBriefly(status, moment) ? "text-warn" : "text-good";
}

function duration(status: RoomStatus, minutes: number) {
  if (status.until == null) return "Rest of day";
  const remaining = minutesRemaining(status, minutes);
  const hours = Math.floor(remaining / 60);
  const rest = remaining % 60;
  return [hours && `${hours} hr`, rest && `${rest} min`].filter(Boolean).join(" ");
}

export function RoomHighlights({ overview, mixed, inspect }: ListProps) {
  const { rooms, longest } = overview;
  const counts = useMemo(() => freeRoomCounts(rooms), [rooms]);
  const currentHour = mixed ? null : Math.floor(rooms[0].moment.minutes / 60);
  const peak = Math.max(1, ...counts);
  return (
    <div className={longest.length ? "grid gap-3 lg:grid-cols-[1.3fr_1fr]" : ""}>
      <section className="card p-3 sm:p-4" aria-label="Free rooms by hour">
        <h2 className="font-semibold">Free rooms by hour</h2>
        <p className="text-xs text-muted">Matching rooms with no class for the whole hour in campus local time</p>
        <ol className="mt-3 grid grid-cols-8 gap-x-1 gap-y-2 text-center text-[11px] min-[420px]:flex min-[420px]:gap-0.5 tabular-nums sm:gap-1 sm:text-xs">
          {counts.map((count, slot) => {
            const hour = FIRST_CLASS_MINUTE / 60 + slot;
            const current = currentHour === hour;
            const label = `${hourLabel(hour)} to ${hourLabel(hour + 1)}, ${freeSummary(count, rooms.length)}`;
            return (
              <li className="min-w-0 flex-1" key={hour} title={label} aria-current={current ? "true" : undefined}>
                <span className="sr-only">{label}</span>
                <div aria-hidden="true" className={current ? "font-bold" : "text-muted"}>
                  {count}
                  <div className={`my-1 flex h-10 min-[420px]:h-16 items-end rounded-sm bg-surface-2 ${current ? "ring-1 ring-ink" : ""}`}>
                    <div className={`w-full rounded-sm ${current ? "bg-good" : "bg-good/50"}`} style={{ height: `${100 * count / peak}%` }} />
                  </div>
                  {hourAxisLabel(hour)}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      {longest.length > 0 && (
        <section className="card p-3 sm:p-4" aria-label="Free the longest">
          <h2 className="font-semibold">Free the longest</h2>
          <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {longest.map(({ room, status, moment }) => (
              <li key={room.id}>
                <button className="h-full w-full cursor-pointer rounded-xl bg-surface-2 px-2 py-1.5 text-left hover:ring-1 hover:ring-accent"
                  aria-haspopup="dialog" onClick={(event) => inspect(room.id, event.currentTarget)}>
                  <span className="block truncate text-sm font-semibold">{room.label}</span>
                  <span className="sr-only">{room.buildingName}. {roomStatusSummary(status)}.</span>
                  <span className={`block text-xs ${statusColor(status, moment)}`}>{duration(status, moment.minutes)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function TimeAxis() {
  return (
    <div className="flex justify-between text-xs text-muted" aria-hidden="true">
      <span>7 AM</span><span>Noon</span><span>5 PM</span><span>10 PM</span>
    </div>
  );
}

function position(minutes: number) {
  return `${100 * (minutes - FIRST_CLASS_MINUTE) / (LAST_CLASS_MINUTE - FIRST_CLASS_MINUTE)}%`;
}

/** Green gaps, muted bookings and a marker at the chosen time, like MacRoomTrack. */
export function RoomTrack({ bookings, moment }: { bookings: RoomBooking[]; moment?: RoomMoment }) {
  const gaps = freeStretches(bookings, FIRST_CLASS_MINUTE, LAST_CLASS_MINUTE);
  return (
    <span aria-hidden="true" className="relative block h-4 overflow-hidden rounded bg-line">
      {gaps.map(([from, to]) => (
        <span key={from} className="absolute inset-y-0 bg-good" title={`Free ${timeLabel(from)} to ${timeLabel(to)}`}
          style={{ left: position(from), right: `calc(100% - ${position(to)})` }} />
      ))}
      {moment && isWithinClassHours(moment) && (
        <span className="pointer-events-none absolute inset-y-0 left-0 z-10 border-r-2 border-ink bg-surface/10" style={{ width: position(moment.minutes) }} />
      )}
      <span className="pointer-events-none absolute inset-0" style={{ background: "linear-gradient(to right, var(--surface) 1px, transparent 1px) 0 0 / calc(100% / 15) 100%" }} />
    </span>
  );
}

export function BuildingList({ overview, mixed, inspect, freeOnly, byNumber, warnings }: ListProps & {
  freeOnly: boolean;
  byNumber: boolean;
  warnings: (local: RoomMoment) => ReactNode;
}) {
  const { index, termCode } = useApp();
  if (freeOnly && !overview.freeCount) return <p className="state">All matching rooms are in use. Clear Free only to see their schedules.</p>;
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">Green shows free time from 7 AM to 10 PM. Select a room to see its classes.</p>
      {overview.buildings.map((building) => {
        const rows = roomRows(building, freeOnly, byNumber);
        if (!rows.length) return null;
        const { code, name, campusCode } = building.building;
        const campus = index?.catalog.campuses.find((item) => item.code === campusCode)?.name ?? campusCode;
        return (
          <section key={code} aria-label={name} className="card p-4">
            <header className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-semibold">{name} <span className="text-sm font-normal text-muted">
                  {code}{campus && ` · ${campus}`}{mixed && ` · ${momentLabel(rows[0].moment)}`}
                </span></h2>
                {mixed && warnings(rows[0].moment)}
              </div>
              <span className="text-sm text-muted">{freeSummary(building.freeCount, building.roomCount)} in building</span>
            </header>
            <div className="mt-2 px-1 sm:ml-[21rem]"><TimeAxis /></div>
            <ul className="divide-y divide-line">
              {rows.map(({ room, status, moment }) => (
                <li key={room.id} className="relative grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1 rounded-lg px-1 py-2 hover:bg-surface-2 sm:grid-cols-[14rem_6rem_1fr]">
                  <button aria-haspopup="dialog" onClick={(event) => inspect(room.id, event.currentTarget)}
                    className="cursor-pointer text-left after:absolute after:inset-0">
                    <span className="block text-sm font-semibold">{room.label}</span>
                    <span className={`block text-sm ${statusColor(status, moment)}`}>{roomStatusSummary(status)}</span>
                  </button>
                  {status.kind === "busy" && (
                    <Link prefetch={false} className="relative text-sm underline"
                      href={courseHref(termCode, status.booking.course)}>{keyId(status.booking.course)}</Link>
                  )}
                  <span className="pointer-events-none col-span-2 sm:col-span-1 sm:col-start-3">
                    <RoomTrack bookings={bookingsOn(room, moment.weekday, moment.date)} moment={moment} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
