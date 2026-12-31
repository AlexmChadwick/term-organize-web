/** SPDX-License-Identifier: AGPL-3.0-only */

import { expect, it } from "vitest";
import { decodeBackup } from "./backup";
import { emptyUserData, mergeUserData } from "./user";
import { pushWatchlist } from "./watch-data";

it.each([
  ["CS", "3000", true], ["ABCDE", "209M", true], ["ABCDEF", "3000", false],
  ["NUID", "1234", false], ["CS", "12345", false], ["cs", "3000", false],
] as const)("uses the same watch key boundary for %s %s on import, save and push", (subject, number, valid) => {
  const watch = {
    termCode: "202730", crn: "12345", courseKey: { subject, number }, addedAt: 1,
    seatCapacity: 20, courseTitle: "Example", sectionLabel: "Lecture",
    lastSeatsRemaining: -1, lastWaitlistRemaining: 0, notifyOnWaitlist: false,
  };
  const data = { ...emptyUserData(), watchlist: [watch] };
  expect(decodeBackup(data) !== null).toBe(valid);
  expect(mergeUserData(data).watchlist).toEqual(valid ? [watch] : []);
  expect(pushWatchlist(data.watchlist) !== null).toBe(valid);
});

it("imports a legacy free-form degree key as a local row", () => {
  const key = { subject: "ABCDEF", number: "3000" };
  const row = { id: "row", key, label: "Independent work", title: "Project", credits: 4 };
  const degree = {
    id: "degree", name: "Example", createdAt: 1, updatedAt: 1, isPrimary: true,
    terms: [], completed: [row], substitutions: [], courseEquivalences: [],
  };
  const data = { ...emptyUserData(), degreePlans: [degree] };
  expect(decodeBackup(data)).not.toBeNull();
  expect(mergeUserData(data).degreePlans[0].completed).toEqual([{ ...row, key: null }]);
});
