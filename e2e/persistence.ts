/** SPDX-License-Identifier: AGPL-3.0-only */

import { expect, type Page } from "@playwright/test";

// The UI can show an edit while the browser is still waiting for the write lock.
export async function expectSavedProfile(page: Page, expected: Record<string, unknown>) {
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("term-organize.user.v1") ?? "{}"),
  )).toMatchObject(expected);
}
