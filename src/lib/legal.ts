/**
 * Legal notices shown in the site.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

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
  "No accounts, no analytics, no tracking. This browser saves schedules and degree plans in localStorage and reads imported files locally. " +
  "Course checks send course codes to this app’s server. Catalog lookups also send flags for attributes and prerequisite evidence. " +
  "While a degree plan is open, the browser refreshes suggestion evidence after five minutes and retries failed lookups automatically. " +
  "The browser compares titles and applies your declared equivalences locally. These requests exclude the file, filename, student name and ID, course titles, and notes. " +
  "View Plan imports skip student names and IDs unless you choose to save them for that import. Each PDF or text export includes saved student details only if you select them for that export. " +
  "Export JSON in Settings always includes any saved student names and IDs. Keep that backup private. " +
  "The browser interprets schedule preferences locally. " +
  "If you turn on closed-browser seat alerts, your browser sends its push subscription, polling interval and watchlist to the server. " +
  "The server stores the subscription, interval and first 40 watched sections to check for openings and send alerts. " +
  "Each section record includes its identifiers, course title, seat capacity, waitlist alert preference and watch history. " +
  "The history includes when you added the section, the last check and alert times, and the last known seat and waitlist availability. " +
  "The site contacts Northeastern only through this app’s server, which requests public pages from nubanner.neu.edu and catalog.northeastern.edu.";

export const DATA_NOTICE =
  "Course information is © Northeastern University and is retrieved from its public class search. Northeastern University and its marks belong to their owners and are used only to say where the data comes from. The bundled Fall 2026 snapshot is not covered by the AGPL license grant.";

export const SEARCHNEU_SUMMARY =
  "This site is an independent browser adaptation of Term Organize, which itself adapts SearchNEU, the course search built by Sandbox at Northeastern University. Portions of the schedule search, Banner parsing, and requisite handling are derived from SearchNEU’s source code and remain under the GNU AGPL v3.";
