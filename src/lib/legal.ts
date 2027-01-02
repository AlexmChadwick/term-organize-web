/**
 * Legal notices shown in the site.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { PUSH_WATCH_LIMIT } from "./watch-data";

export const APP_NAME = "Term Organize";

export const UNOFFICIAL_NOTICE =
  "Term Organize is unofficial. Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.";

export const APP_COPYRIGHT = "Copyright (C) 2026 Term Organize contributors.";

export const UPSTREAM_COPYRIGHT =
  "Copyright (C) Sandbox at Northeastern University and the SearchNEU contributors.";

export const LICENSE_GRANT =
  "Term Organize is free software: you can redistribute it and modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation.";

export const NO_WARRANTY =
  "This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.";

export const SOURCE_URL = "https://github.com/AlexmChadwick/term-organize-web";

export const SEARCHNEU_URL = "https://github.com/sandboxnu/searchneu";

export const SOURCE_OFFER = `The complete corresponding source code for this website is available under the GNU Affero General Public License v3.0 at ${SOURCE_URL}.`;

export const PRIVACY_NOTICE =
  `Your audit files, full schedules and full degree plans stay on this device unless you export them. Student headers and source filenames are discarded. Keep personal details out of plan names, course titles and notes. Course codes from your plans are sent to this server for catalog lookups. It requests public course data from Banner. Choosing a program sends its catalog page URL to this server. The URL includes the program path and, for an archived edition, the catalog year. The server caches public pages from Northeastern’s catalog in memory by URL. It reuses each page for up to one week. Seat checks send terms and course codes. If you turn on closed-browser alerts, this server stores your push subscription, check interval, revision and last run time. For the first ${PUSH_WATCH_LIMIT} watched sections across all terms it stores the term, CRN, course code, seat and waitlist counts and waitlist alert choice. The server uses these records for alerts. Term Organize has no accounts or analytics.`;

export const DATA_NOTICE =
  "Course information is © Northeastern University and is retrieved from its public class search. Northeastern University and its marks belong to their owners and are used only to say where the data comes from. The AGPL license grant excludes the bundled Fall 2026 and Spring 2027 snapshots.";

export const SEARCHNEU_SUMMARY =
  "This site is an independent browser adaptation of Term Organize, which itself adapts SearchNEU, the course search built by Sandbox at Northeastern University. Portions of the schedule search, Banner parsing, and requisite handling are derived from SearchNEU’s source code and remain under the GNU AGPL v3.";
