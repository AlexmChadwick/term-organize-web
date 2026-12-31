/**
 * Rate My Professors search link for a professor page.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * The URL matches ProfessorPage.rateMyProfessorsURL in the Swift app: school 696
 * is Northeastern, and the query is the display name.
 */

import { rateMyProfessorsURL } from "./catalog-support";
import { instructorDisplayName } from "./models";

export const RATE_MY_PROFESSORS_NOTE =
  "Opens ratemyprofessors.com in your browser. Ratings and reviews there come from students and aren't affiliated with Northeastern or this app.";

/** Search URL for the name shown on the professor page. */
export function professorRateMyProfessorsURL(name: string): string {
  return rateMyProfessorsURL(instructorDisplayName(name));
}
