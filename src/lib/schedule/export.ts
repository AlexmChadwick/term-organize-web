/**
 * Schedule exports for registration and sharing.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { CourseSection } from "../models";

export function registrationText(sections: CourseSection[]): string {
  return sections.map((section) => section.crn).join("\n");
}
