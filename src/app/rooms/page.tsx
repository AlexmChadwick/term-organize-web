"use client";

import { Button, Select, TextInput } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import type { CatalogIndex } from "@/lib/catalog-index";
import { DAY_FULL, termShortName } from "@/lib/models";
import {
  campusAvailability, isWithinClassHours, momentLabel, roomCampuses, roomClassDates,
  roomClock, roomOverview, selectedMoment, typicalTime, type RoomMoment, type RoomSelection,
} from "@/lib/rooms";
import { freeSummary } from "@/lib/shell-support";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { RoomDetails } from "./room-details";
import { BuildingList, RoomHighlights } from "./room-list";

export default function RoomsPage() {
  const { index, termCode, catalogStatus, catalogError, catalogDetail, rebuildTerm } = useApp();
  if (!index || index.catalog.term.code !== termCode) {
    if (catalogStatus === "error" || catalogStatus === "missing") {
      return (
        <div className="state">
          <p role="alert">{catalogError || "Room data is unavailable for this term."}</p>
          <Button className="mt-2" onClick={() => void rebuildTerm()}>Download catalog</Button>
        </div>
      );
    }
    return <p className="state text-muted" role="status">{catalogDetail || "Loading rooms from the catalog…"}</p>;
  }
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Free rooms</h1>
        <p className="text-muted">
          {termShortName(index.catalog.term)} · Campus local time · Based on the catalog snapshot. Rooms may be locked or reserved.
        </p>
      </header>
      {index.buildings.length ? <RoomBrowser key={termCode} index={index} /> : (
        <p className="state">This catalog has no classroom locations. Try another term or refresh the catalog in <Link className="underline" href="/settings">Settings</Link>.</p>
      )}
    </div>
  );
}

function useCampusClock(live: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!live) return;
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      const date = new Date();
      setNow(date);
      timer = window.setTimeout(tick, 60_000 - date.getTime() % 60_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("pageshow", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pageshow", tick);
    };
  }, [live]);
  return now;
}

function RoomTimePicker({ selection, now, mixed, onChange }: {
  selection: RoomSelection;
  now: RoomMoment;
  mixed: boolean;
  onChange: (selection: RoomSelection) => void;
}) {
  const live = selection.kind === "now";
  const date = selection.kind === "date" ? selection.date : now.date!;
  const time = live ? roomClock(now.minutes) : selection.time;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div role="group" aria-label="Check availability" className="flex gap-1 rounded-full border border-line bg-surface p-1">
        <Button variant={live ? "solid" : "ghost"} className="tiny" aria-pressed={live}
          onClick={() => onChange({ kind: "now" })}>Now</Button>
        <Button variant={selection.kind === "date" ? "solid" : "ghost"} className="tiny" aria-pressed={selection.kind === "date"}
          onClick={() => onChange({ kind: "date", date, time })}>Pick a date</Button>
        <Button variant={selection.kind === "week" ? "solid" : "ghost"} className="tiny" aria-pressed={selection.kind === "week"}
          onClick={() => onChange({ kind: "week", weekday: selectedMoment(selection, now)?.weekday ?? now.weekday, time: live ? typicalTime(now) : time })}>
          Typical week
        </Button>
      </div>
      {!mixed && <div className="grid w-full grid-cols-[1.2fr_1fr] gap-2 sm:w-auto">
        {selection.kind === "week" ? (
          <label className="label">
            Weekday
            <Select value={selection.weekday} onChange={(event) => onChange({ ...selection, weekday: Number(event.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 0].map((day) => <option key={day} value={day}>{DAY_FULL[day]}</option>)}
            </Select>
          </label>
        ) : (
          <label className="label">
            Date
            <TextInput required type="date" value={date} onChange={(event) => onChange({ kind: "date", date: event.target.value, time })} />
          </label>
        )}
        <label className="label">
          Time
          <TextInput required type="time" value={time} onChange={(event) => onChange(selection.kind === "week"
            ? { ...selection, time: event.target.value }
            : { kind: "date", date, time: event.target.value })} />
        </label>
      </div>}
    </div>
  );
}

function RoomBrowser({ index }: { index: CatalogIndex }) {
  const { user } = useApp();
  const [selection, setSelection] = useState<RoomSelection>({ kind: "now" });
  const live = selection.kind === "now";
  const instant = useCampusClock(live);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [byNumber, setByNumber] = useState(false);
  const [mostFree, setMostFree] = useState(true);
  const [campus, setCampus] = useState<string>();
  const [roomID, setRoomID] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const dates = useMemo(() => roomClassDates(index.catalog.sections), [index]);
  const campuses = useMemo(() => roomCampuses(index.buildings, index.catalog.campuses), [index]);
  const campusCode = campuses.find((item) => campus === undefined
    ? item.name === user.preferences.preferredCampus : item.code === campus)?.code ?? "";
  const { items, now, moment, mixed } = useMemo(() => campusAvailability(index.buildings, campusCode, selection, instant),
    [index, campusCode, selection, instant]);
  const overview = useMemo(() => roomOverview(items, query, mostFree), [items, query, mostFree]);
  function when(local: RoomMoment) {
    return `${live ? "Right now" : local.date ?? "Typical week"} · ${momentLabel(local)}`;
  }
  const range = dates && `Most classes meet from ${dates.start} to ${dates.end}.`;
  const outsideDates = ({ date }: RoomMoment) => date && dates && (date < dates.start || date > dates.end);
  const allOutsideDates = overview.rooms.length > 0 && overview.rooms.every(({ moment }) => outsideDates(moment));
  const allOutsideHours = overview.rooms.length > 0 && overview.rooms.every(({ moment }) => !isWithinClassHours(moment));
  // Keep following the same room across the minute it drops out of Free only.
  const selected = roomID ? overview.rooms.find(({ room }) => room.id === roomID) : undefined;

  function inspect(id: string, button: HTMLButtonElement) {
    opener.current = button;
    setRoomID(id);
  }

  function warnings(local?: RoomMoment) {
    const showRange = local ? !allOutsideDates && outsideDates(local) : allOutsideDates;
    const outsideHours = local ? !allOutsideHours && !isWithinClassHours(local) : allOutsideHours;
    return (
      <>
        {showRange && <p className="mt-1 text-sm text-warn">{range} Choose Typical week to see the regular schedule.</p>}
        {outsideHours && <p className="mt-1 text-sm text-warn">Outside regular class hours (7 AM to 10 PM), most buildings are locked.</p>}
      </>
    );
  }

  return (
    <>
      <RoomTimePicker selection={selection} now={now} mixed={mixed} onChange={setSelection} />
      <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-[2fr_1.5fr_1fr_1fr_auto]">
        <label className="label">
          Building or room
          <input className="field" ref={search} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Snell, WVH, 108" />
        </label>
        <label className="label">
          Campus
          <Select value={campusCode} onChange={(event) => setCampus(event.target.value)}>
            <option value="">All campuses</option>
            {campuses.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
          </Select>
        </label>
        <label className="label">
          Sort buildings
          <Select value={mostFree ? "free" : "name"} onChange={(event) => setMostFree(event.target.value === "free")}>
            <option value="free">Most free rooms</option>
            <option value="name">Name</option>
          </Select>
        </label>
        <label className="label">
          Sort rooms
          <Select value={byNumber ? "number" : "availability"} onChange={(event) => setByNumber(event.target.value === "number")}>
            <option value="availability">Availability</option>
            <option value="number">Room number</option>
          </Select>
        </label>
        <label className="label py-2">
          <input type="checkbox" checked={freeOnly} onChange={(event) => setFreeOnly(event.target.checked)} />
          Free only
        </label>
      </div>
      {!moment ? <p className="state" role="status">Choose a valid day and time to see room availability.</p> : (
        <>
          <div>
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted">
              <strong role="status" className="text-xl text-ink">{freeSummary(overview.freeCount, overview.rooms.length)}</strong>
              {mixed ? "Right now · Local times by building" : when(moment)}
            </p>
            {warnings()}
            {!moment.date && <p className="mt-1 text-sm text-muted">A typical week excludes sessions shorter than three weeks.</p>}
          </div>
          {overview.rooms.length > 0 ? (
            <>
              <RoomHighlights overview={overview} mixed={mixed} inspect={inspect} />
              <BuildingList overview={overview} mixed={mixed} inspect={inspect} freeOnly={freeOnly} byNumber={byNumber}
                warnings={warnings} />
            </>
          ) : <p className="state text-muted">No rooms match. Try another campus or clear the building filter.</p>}
          {selected && (
            <RoomDetails room={selected.room} moment={selected.moment} live={live} when={when(selected.moment)}
              warning={outsideDates(selected.moment) ? range : null}
              close={() => setRoomID(undefined)}
              restoreFocus={() => (opener.current?.isConnected ? opener.current : search.current)?.focus()} />
          )}
        </>
      )}
    </>
  );
}
