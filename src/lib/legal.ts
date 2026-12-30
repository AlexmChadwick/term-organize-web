/**
 * Legal notices shown in the site.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { PUSH_WATCH_LIMIT } from "./watch-data";

export const APP_NAME = "Term Organize";

export const UNOFFICIAL_NOTICE =
  "Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.";

export const APP_COPYRIGHT = "Copyright (C) 2026 Term Organize contributors.";

export const UPSTREAM_COPYRIGHT =
  "Copyright (C) Sandbox at Northeastern University and the SearchNEU contributors.";

export const LICENSE_GRANT =
  "Term Organize is free software: you can redistribute it and modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation.";

export const NO_WARRANTY =
  "This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.";

export const SOURCE_URL = "https://github.com/AlexmChadwick/Northeastern-Term-Organize";

export const SEARCHNEU_URL = "https://github.com/sandboxnu/searchneu";

export const SOURCE_OFFER = `Term Organize is free software licensed under the GNU Affero General Public License v3.0. Its complete corresponding source code is available at ${SOURCE_URL}. This website is a browser port of that project, released under the same license.`;

export const PRIVACY_NOTICE =
  `No accounts, no analytics, no tracking. Your schedules and degree plans stay in this browser (localStorage). You can export them as a JSON file and import that file in another browser. Degree audits are read in the browser. The app discards student headers and filenames. Course lookups send course codes and flags for attributes and prerequisite evidence to this server. This browser compares titles and applies your declared equivalences. Keep personal details out of names, labels, titles and notes. Review exports before sharing them. The browser parses your schedule preferences locally. If you turn on seat alerts for a closed browser, this server stores the push subscription, check interval and last run time. It stores section and course codes, seat and waitlist counts and the waitlist alert choice for the first ${PUSH_WATCH_LIMIT} watched sections across all terms. It uses these only for alerts. The site contacts Northeastern only through this app’s server, which requests public pages from nubanner.neu.edu and catalog.northeastern.edu.`;

export const DATA_NOTICE =
  "Course information is © Northeastern University and is retrieved from its public class search. Northeastern University and its marks belong to their owners and are used only to say where the data comes from. The bundled Fall 2026 snapshot is not covered by the AGPL license grant.";

export const SEARCHNEU_SUMMARY =
  "This site is an independent browser adaptation of Term Organize, which itself adapts SearchNEU, the course search built by Sandbox at Northeastern University. Portions of the schedule search, Banner parsing, and requisite handling are derived from SearchNEU’s source code and remain under the GNU AGPL v3.";
