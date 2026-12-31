/** SPDX-License-Identifier: AGPL-3.0-only */

import type { CourseInfo } from "./course-info";
import type { PrerequisiteEvidence } from "./degree/suggestions";
import type { CourseKey } from "./models";

export const COURSE_INFO_BATCH_SIZE = 80;

export interface CatalogCourseAnswer {
  id: string;
  kind: "found" | "notFound" | "failed";
  info?: CourseInfo;
  evidence?: PrerequisiteEvidence | null;
}

export interface CatalogAttributeAnswer {
  id: string;
  type: "found" | "notFound" | "failed";
  codes?: string[];
  term?: string;
}

export interface CourseCatalogLookup {
  courses: CatalogCourseAnswer[];
  attributes: CatalogAttributeAnswer[];
  equivalences: CourseKey[][];
}
