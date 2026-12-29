/**
 * Seat-alert comparison.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * The open-seat rules follow SearchNEU's section updater
 * (packages/scraper/src/update/main.ts), © Sandbox at Northeastern University
 * and the SearchNEU contributors, AGPL-3.0. Web port of WatchlistComparison.swift:
 * a seat alert when a section goes from no seats to some, a waitlist alert when
 * a full waitlist gains room.
 */

import type { CourseKey, CourseSection } from "./models";
import { keyId, openSeats } from "./models";
import type { WatchItem } from "./user";
import { watchId } from "./user";

/** A new watch, seeded with open seats so a queued section alerts only once seats truly open. */
export function newWatchItem(section: CourseSection, termCode: string, now: number): WatchItem {
  return {
    termCode,
    crn: section.crn,
    courseKey: { subject: section.subject, number: section.number },
    courseTitle: section.title,
    sectionLabel: `${section.classType} ${section.sectionNumber}`.trim(),
    addedAt: now,
    lastSeatsRemaining: openSeats(section),
    lastWaitlistRemaining: section.waitlistRemaining,
    seatCapacity: section.seatCapacity,
    lastCheckedAt: now,
    notifyOnWaitlist: true,
  };
}

export interface WatchAlert {
  kind: "seats" | "waitlist";
  termCode: string;
  crn: string;
  courseKey: CourseKey;
  courseTitle: string;
  sectionName: string;
  seatsRemaining: number;
  seatCapacity: number;
  waitlistRemaining: number;
  title: string;
  body: string;
  url: string;
}

export interface WatchOutcome {
  items: WatchItem[];
  alerts: WatchAlert[];
  missingIDs: string[];
  /** Terms for which fresh data was available. */
  checkedTermCodes: string[];
}

export function sectionName(section: CourseSection): string {
  const number = section.sectionNumber.trim();
  return number ? `${section.classType} ${number}` : section.classType;
}

/** Copy only the check fields. The caller owns membership, labels and preferences. */
export function withWatchCheck(item: WatchItem, check: WatchItem): WatchItem {
  return {
    ...item,
    checkGeneration: check.checkGeneration,
    checkVersion: check.checkVersion,
    pendingDelivery: check.pendingDelivery,
    lastCheckedAt: check.lastCheckedAt,
    lastNotifiedAt: check.lastNotifiedAt,
    lastSeatsRemaining: check.lastSeatsRemaining,
    lastWaitlistRemaining: check.lastWaitlistRemaining,
    seatCapacity: check.seatCapacity,
    missing: check.missing,
  };
}

export function reconcileWatchChecks(items: WatchItem[], saved: WatchItem[]): WatchItem[] {
  const latest = new Map(saved.map(item => [watchId(item), item]));
  return items.map(item => {
    const check = latest.get(watchId(item));
    // The snapshot owns the counts even when a restarted counter happens to match.
    if (!check?.checkVersion || check.addedAt !== item.addedAt) return item;
    return withWatchCheck(item, check);
  });
}

/** An opening stays eligible while delivery is pending and the space is still available. */
export function watchOpening(item: WatchItem, seats: number, waitlist: number): WatchItem["pendingDelivery"] {
  if (seats > 0) return item.lastSeatsRemaining <= 0 || item.pendingDelivery === "seats" ? "seats" : undefined;
  if (item.notifyOnWaitlist && waitlist > 0 && (item.lastWaitlistRemaining <= 0 || item.pendingDelivery === "waitlist")) {
    return "waitlist";
  }
}

export function compareWatchlist(
  items: WatchItem[],
  live: Record<string, Record<string, CourseSection[]>>,
  now = Date.now(),
  delivery: "immediate" | "pending" = "immediate",
): WatchOutcome {
  const updated = items.map((item) => ({ ...item }));
  const alerts: WatchAlert[] = [];
  const missingIDs: string[] = [];
  updated.forEach((item, index) => {
    const termSections = live[item.termCode];
    if (!termSections) return;
    const section = (termSections[keyId(item.courseKey)] ?? []).find((s) => s.crn === item.crn);
    if (!section) {
      missingIDs.push(watchId(item));
      updated[index] = { ...item, missing: true, lastCheckedAt: now };
      return;
    }
    // Freed seats go to the waitlist first, so a waitlisted section has no open seats.
    const seats = openSeats(section);
    const kind = watchOpening(item, seats, section.waitlistRemaining);
    const next: WatchItem = {
      ...item,
      missing: false,
      pendingDelivery: undefined,
      lastSeatsRemaining: seats,
      lastWaitlistRemaining: section.waitlistRemaining,
      seatCapacity: section.seatCapacity,
      lastCheckedAt: now,
    };
    if (kind) {
      if (delivery === "pending") next.pendingDelivery = kind;
      else next.lastNotifiedAt = now;
      const code = keyId(item.courseKey);
      const name = sectionName(section);
      alerts.push({
        kind,
        termCode: item.termCode,
        crn: item.crn,
        courseKey: item.courseKey,
        courseTitle: item.courseTitle,
        sectionName: name,
        seatsRemaining: seats,
        seatCapacity: section.seatCapacity,
        waitlistRemaining: section.waitlistRemaining,
        title: kind === "seats" ? `Seats open in ${code}` : `Waitlist spot open in ${code}`,
        body:
          kind === "seats"
            ? `${section.seatCapacity > 0 ? `${seats} of ${section.seatCapacity} seats` : seats === 1 ? "1 seat" : `${seats} seats`} in ${name} (CRN ${item.crn}). Register soon!`
            : `${section.waitlistRemaining === 1 ? "1 waitlist spot" : `${section.waitlistRemaining} waitlist spots`} open in ${name} (CRN ${item.crn}). Join soon!`,
        url: `termorganize://section/${item.termCode}/${item.crn}`,
      });
    }
    updated[index] = next;
  });
  return { items: updated, alerts, missingIDs, checkedTermCodes: Object.keys(live) };
}

export type WatchStatus = "open" | "waitlist" | "full" | "missing";

/** Availability of a watched section as of its last check. Missing wins over the last numbers. */
export function watchlistStatus(item: WatchItem, isMissing = item.missing): WatchStatus {
  if (isMissing) return "missing";
  if (item.lastSeatsRemaining > 0) return "open";
  if (item.lastWaitlistRemaining > 0) return "waitlist";
  return "full";
}

/** One line describing the numbers behind the status, e.g. `3 of 40 open`. */
export function watchlistDetail(status: WatchStatus, item: WatchItem): string {
  switch (status) {
    case "open":
      return item.seatCapacity > 0
        ? `${item.lastSeatsRemaining} of ${item.seatCapacity} open`
        : `${item.lastSeatsRemaining} open`;
    case "waitlist": {
      const spots = item.lastWaitlistRemaining;
      return `Full \u00b7 ${spots} waitlist ${spots === 1 ? "spot" : "spots"} open`;
    }
    case "full":
      return "Full";
    case "missing":
      return "No longer listed";
  }
}

/** The same numbers phrased for speech: `3 of 40 seats open`. */
export function watchlistSpokenDetail(status: WatchStatus, item: WatchItem): string {
  if (status !== "open") return watchlistDetail(status, item);
  const seats = item.lastSeatsRemaining;
  return item.seatCapacity > 0
    ? `${seats} of ${item.seatCapacity} seats open`
    : `${seats} ${seats === 1 ? "seat" : "seats"} open`;
}

/** `just now`, `5 min ago`, `3 hr ago`, `yesterday`, `4 days ago`. */
export function watchlistAgo(date: number, now: number): string {
  const seconds = Math.max(0, now - date);
  if (seconds < 60) return "just now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} hr ago`;
  const days = Math.floor(seconds / 86_400);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
