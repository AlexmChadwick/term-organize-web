/**
 * On-device course search: codes, titles, shorthand, typos, instructors.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Web port of Services/SearchEngine.swift. Independent of SearchNEU's MiniSearch
 * client, with the same ideas: code boosts, prefixes, typo tolerance, every token
 * must match.
 */

import type { CatalogIndex } from "./catalog-index";
import type { Course, CourseSection, SearchFilters, SearchSort, Subject } from "./models";
import {
  compareCourseKeys,
  courseMatchesFilters,
  hasSectionFilters,
  keyId,
  sectionMatchesFilters,
} from "./models";

export interface InstructorHit {
  name: string;
  displayName: string;
  email?: string | null;
}

export interface SearchResult {
  course: Course;
  stats: ReturnType<CatalogIndex["stats"]>;
  score: number;
  matchNote?: string;
  id: string;
}

export interface SearchResponse {
  results: SearchResult[];
  crnMatch?: CourseSection;
  instructors: InstructorHit[];
  subjects: Subject[];
}

const STOP = new Set(["and", "of", "the", "to", "in", "for", "a", "an", "with", "on", "at", "intro", "introduction"]);

const ALIASES: Record<string, string> = {
  orgo: "organic chemistry",
  ochem: "organic chemistry",
  linalg: "linear algebra",
  diffeq: "differential equations",
  diffeqs: "differential equations",
  stats: "statistics",
  stat: "statistics",
  econ: "economics",
  psych: "psychology",
  chem: "chemistry",
  ml: "machine learning",
  ai: "artificial intelligence",
  hci: "human computer interaction",
  ood: "object oriented",
  algo: "algorithms",
  algos: "algorithms",
  swe: "software engineering",
  nlp: "natural language processing",
  db: "databases",
  dbs: "databases",
  fundies: "program design",
  compsci: "computer science",
  cs1: "program design implementation 1",
  discrete: "discrete",
  theory: "theory",
  calc: "calculus",
  bio: "biology",
  phys: "physics",
  intl: "international",
  mgmt: "management",
  acct: "accounting",
  mktg: "marketing",
  philo: "philosophy",
  poli: "political",
  polisci: "political science",
  comm: "communication",
  comms: "communication",
  lab: "lab",
};

export function normalizeSearch(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function searchWords(s: string): string[] {
  const n = normalizeSearch(s);
  return n ? n.split(" ") : [];
}

export function expandAliases(normalized: string, subjectCodes: Set<string>): string {
  return normalized
    .split(" ")
    .filter(Boolean)
    .map((word) => (subjectCodes.has(word.toUpperCase()) ? word : (ALIASES[word] ?? word)))
    .join(" ");
}

export function editDistance(a: string, b: string, limit: number): number {
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  // Only cells within the edit limit of the diagonal can lead to a match.
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= Math.min(limit, b.length); j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const start = Math.max(1, i - limit);
    const end = Math.min(b.length, i + limit);
    curr[start - 1] = start === 1 ? i : limit + 1;
    if (i + limit <= b.length) prev[end] = limit + 1;
    let rowMin = limit + 1;
    for (let j = start; j <= end; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      rowMin = Math.min(rowMin, curr[j]!);
    }
    if (rowMin > limit) return limit + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[b.length]!;
}

function parseCourseCode(normalized: string, subjects: Map<string, Subject>): { subject: string; number: string } | null {
  const compact = normalized.replace(/ /g, "");
  let i = 0;
  while (i < compact.length && /[a-z]/i.test(compact[i]!)) i++;
  const letters = compact.slice(0, i);
  const rest = compact.slice(i);
  if (letters.length < 2 || letters.length > 5 || !subjects.has(letters.toUpperCase())) return null;
  if (rest.length > 4 || ![...rest].every((c) => /[a-z0-9]/i.test(c))) return null;
  if (!rest) return normalized === letters ? { subject: letters, number: "" } : null;
  if (!/[0-9]/.test(rest[0]!)) return null;
  return { subject: letters, number: rest };
}

function prepareQuery(tokens: string[], phrase: string) {
  const meaningful = tokens.filter((t) => !STOP.has(t));
  return {
    phrase,
    wantsIntro: tokens.some((t) => t === "intro" || t === "introduction" || t === "introductory"),
    requiredTitleHits: Math.max(1, meaningful.length),
    tokens: (meaningful.length ? meaningful : tokens).map((token) => ({
      token,
      numeric: /^\d+$/.test(token),
      // A word like "advanced" occurs in many titles. Cache only for this query.
      fuzzy: new Map<string, boolean>(),
    })),
  };
}

function hasPrefix(words: Iterable<string>, prefix: string) {
  for (const word of words) if (word.startsWith(prefix)) return true;
  return false;
}

function scoreTokens(
  query: ReturnType<typeof prepareQuery>,
  doc: CatalogIndex["documents"][number],
): { score: number; note?: string } | null {
  let total = 0;
  let titleHits = 0;
  let note: string | undefined;
  const { phrase, wantsIntro } = query;
  for (const { token, numeric, fuzzy } of query.tokens) {
    let best = 0;
    let bestNote: string | undefined;
    if (token === doc.subjectLower) best = Math.max(best, 50);
    if (token === doc.numberLower) best = Math.max(best, 60);
    else if (numeric && doc.numberLower.startsWith(token)) best = Math.max(best, 30);
    if (doc.titleWords.includes(token)) {
      best = Math.max(best, 40);
      titleHits++;
    } else if (token.length >= 2 && doc.titleWords.some((w) => w.startsWith(token))) {
      best = Math.max(best, 28);
      titleHits++;
    }
    if (doc.subjectWords.some((w) => w.startsWith(token))) best = Math.max(best, token.length >= 3 ? 20 : 8);
    if (doc.nupathShorts.has(token)) best = Math.max(best, 15);
    if (best === 0 && token.length >= 2 && doc.topicWords.some((w) => w.startsWith(token))) {
      best = 24;
      bestNote = "Topic match";
    }
    if (best === 0 && token.length >= 2) {
      const instructor = doc.instructors.find((i) => hasPrefix(i.words, token));
      if (instructor) {
        best = 22;
        bestNote = `Taught by ${instructor.name}`;
      }
    }
    if (
      best === 0 &&
      token.length >= 3 &&
      (doc.descriptionWords.has(token) || (token.length >= 5 && hasPrefix(doc.descriptionWords, token)))
    ) {
      best = 6;
      bestNote = `Description mentions “${token}”`;
    }
    if (best === 0 && token.length >= 4) {
      const limit = token.length >= 7 ? 2 : 1;
      for (const word of doc.titleWords) {
        let hit = fuzzy.get(word);
        if (hit === undefined) {
          hit = editDistance(word, token, limit) <= limit ||
            (word.length > token.length && editDistance(word.slice(0, token.length), token, 1) <= 1);
          fuzzy.set(word, hit);
        }
        if (hit) {
          best = 12;
          titleHits++;
          break;
        }
      }
    }
    if (best === 0) return null;
    total += best;
    if (!note) note = bestNote;
  }
  if (doc.titleNormalized === phrase) total += 150;
  else if (doc.titleNormalized.startsWith(phrase)) total += 80;
  else if (phrase.length >= 4 && doc.titleNormalized.includes(phrase)) total += 50;
  if (titleHits >= query.requiredTitleHits) {
    total += 25;
    note = undefined;
  }
  if (wantsIntro && doc.level != null) total += doc.level === 1 ? 15 : doc.level === 2 ? 6 : 0;
  total -= doc.numeric / 10_000;
  return { score: total, note };
}

const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function sortResults(results: SearchResult[], sort: SearchSort): void {
  if (sort === "relevance") {
    results.sort((a, b) => (a.score !== b.score ? b.score - a.score : compareCourseKeys(a.course, b.course)));
  } else if (sort === "courseNumber") {
    results.sort((a, b) => compareCourseKeys(a.course, b.course));
  } else if (sort === "title") {
    results.sort((a, b) => byTitle.compare(a.course.title, b.course.title));
  } else {
    results.sort((a, b) =>
      a.stats.seatsRemaining !== b.stats.seatsRemaining
        ? b.stats.seatsRemaining - a.stats.seatsRemaining
        : compareCourseKeys(a.course, b.course),
    );
  }
}

export function searchCatalog(
  index: CatalogIndex,
  textRaw: string,
  filters: SearchFilters,
  sort: SearchSort,
): SearchResponse {
  const response: SearchResponse = { results: [], instructors: [], subjects: [] };
  const text = textRaw.trim();

  const filterSections = hasSectionFilters(filters);
  const matchingStats = (course: Course) => {
    if (!courseMatchesFilters(course, filters)) return null;
    if (!filterSections) return index.stats(course);
    const all = index.sectionsOf(course);
    const matches = all.filter((section) => sectionMatchesFilters(section, filters));
    if (!matches.length) return null;
    return matches.length === all.length ? index.stats(course) : index.statsFrom(matches);
  };

  if (text.length === 5 && /^\d{5}$/.test(text)) {
    const section = index.sectionByCRN(text);
    if (section) response.crnMatch = section;
  }

  if (!text) {
    for (const course of index.courses) {
      const stats = matchingStats(course);
      if (stats) response.results.push({ course, stats, score: 0, id: keyId(course) });
    }
    sortResults(response.results, sort === "relevance" ? "courseNumber" : sort);
    return response;
  }

  const rawNormalized = normalizeSearch(text);
  const normalized = expandAliases(rawNormalized, index.subjectCodes);
  const tokens = normalized.split(" ").filter(Boolean);
  if (!tokens.length) return response;

  response.subjects = index.activeSubjects.filter((subject) => {
    const name = normalizeSearch(subject.name);
    return (
      subject.code.toLowerCase() === rawNormalized ||
      name === rawNormalized ||
      name === normalized ||
      (rawNormalized.length >= 4 && name.startsWith(rawNormalized))
    );
  });

  const rawTokens = rawNormalized.split(" ").filter(Boolean);
  if (rawTokens.every((t) => t.length >= 2) && !rawTokens.every((t) => /^\d+$/.test(t))) {
    for (const { name, displayName, email } of index.instructors) {
      const words = index.instructorWords.get(displayName)!;
      if (!rawTokens.every((token) => hasPrefix(words, token))) continue;
      response.instructors.push({ name, displayName, email });
      if (response.instructors.length === 8) break;
    }
  }

  const code = parseCourseCode(rawNormalized, index.subjectsByCode);
  const query = prepareQuery(tokens, normalized);
  const documents = code ? index.documentsBySubject.get(code.subject) ?? [] : index.documents;
  for (const doc of documents) {
    let score = 0;
    let note: string | undefined;
    if (code) {
      if (!code.number) score = 600 - doc.numeric / 100;
      else if (doc.numberLower === code.number) score = 2000;
      else if (doc.numberLower.startsWith(code.number)) score = 1200 - (doc.numberLower.length - code.number.length);
      else continue;
    } else {
      const match = scoreTokens(query, doc);
      if (!match) continue;
      score = match.score;
      note = match.note;
    }
    const course = index.course(doc.key);
    if (!course) continue;
    const stats = matchingStats(course);
    if (stats) response.results.push({ course, stats, score, matchNote: note, id: keyId(doc.key) });
  }
  sortResults(response.results, sort);
  return response;
}

export {
  HomeQuickSearch,
  ProfessorPage,
  SearchDayPreset,
  SearchExampleCache,
  SearchFilterTitles,
  SearchTimeOfDay,
  browseLevelNoun,
  browseLevelTitle,
  browseSummaryText,
  courseStatusSymbol,
  degreePlanStandingSpoken,
  degreePlanStandingText,
} from "./catalog-support";
