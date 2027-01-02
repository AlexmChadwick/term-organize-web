/**
 * Deterministic stand-in for the on-device schedule assistant.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Apple Intelligence is not available in the browser. This parser reads the same
 * wishes the survey stores (times of day, limits, days off, breaks, blocked
 * times, format, seats) using the grounding cues in ScheduleAssistant.swift, and
 * only keeps a field when the student's words mention it.
 */

import { DAY_SHORT, dayIndices, parseDayName, timeLabel } from "./models";
import type { SchedulePreferences, TimeBand } from "./preferences";
import { DAILY_CLASS_LIMIT, DAILY_MINUTE_LIMIT, emptyPreferences, normalizePreferences, setBandPreference, TIME_BANDS, TIME_BAND_RANGE } from "./preferences";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

/** Plain apostrophes, including in a typed "cant" or "wont". */
function plainText(text: string): string {
  return text.replace(/’/g, "'").replace(/\b(ca|wo|would|should|could|do|does|did|is|are)nt\b/gi, "$1n't");
}

export interface PreferenceDraft {
  preferredTimes: TimeBand[];
  avoidedTimes: TimeBand[];
  earliestStart?: string;
  latestEnd?: string;
  timeLimitsAreFlexible?: boolean;
  daysOff: number[];
  daysOffAreRequired?: boolean;
  layout?: "fewerDays" | "spreadOut";
  maxClassesPerDay?: number;
  maxHoursPerDay?: number;
  breaks?: "avoidBackToBack" | "timeToWalk";
  wantsLunchBreak?: boolean;
  blockedTimes: { label: string; days: number[]; start: string; end: string }[];
  format?: "inPerson" | "online" | "hybrid";
  seats?: "openSeatsOnly" | "waitlistOK";
  notes: string[];
}

export function emptyDraft(): PreferenceDraft {
  return { preferredTimes: [], avoidedTimes: [], daysOff: [], blockedTimes: [], notes: [] };
}

const DAY = /\b(?:sun|mon|tue|wed|thu|fri|sat|tues|thurs?|(?:satur|sun|mon|tues|wednes|thurs|fri)days?|weekends?)\b/;

const BAND_CUES: [TimeBand, RegExp][] = [
  ["earlyMorning", /\b(?:early mornings?|[78] ?am|dawn)\b/],
  ["morning", /\b(?:(?<!early )mornings?|early class(?:es)?|(?:9|10|11) ?am)\b/],
  ["midday", /\b(?:midday|noon|lunchtime|(?:12|1) ?pm)\b/],
  ["afternoon", /\b(?:afternoons?|after lunch|[234] ?pm)\b/],
  ["evening", /\b(?:evenings?|[56] ?pm)\b/],
  ["night", /\b(?:nights?|late class(?:es)?|[789] ?pm)\b/],
];

// "So" and "because" start a new thought, unlike "so early" or "so late".
const SO = /\bso\b(?! (?:early|late|much|soon)\b)/;
const NEW_THOUGHT = new RegExp(SO.source + "|\\b(?:because|since)\\b");

// A bare list connector carries the same request forward. New wording such as
// "and prefer" or "but avoid" starts a separate request.
function* cueContexts(text: string, cues: RegExp) {
  let end = 0;
  let prefix = "";
  for (const match of text.matchAll(cues)) {
    const gap = text.slice(end, match.index);
    const connector = gap.trim().replace(/^(?:class(?:es)?|sections?|courses?)\b */, "");
    if (!end || !/^(?:,|,? *(?:and|or|nor|&|\/))$/.test(connector)) {
      prefix = gap.split(/[,;.\n]|\b(?:and|or|but)\b/).at(-1)!.split(SO).at(-1)!;
    }
    yield { word: match[0], prefix };
    end = match.index + match[0].length;
  }
}

const INABILITY = /\b(?:can't|cannot|can not)\b/;
const REFUSAL = new RegExp(INABILITY.source + "|\\b(?:won't|wouldn't|shouldn't|never|dislike|refuse|unable)\\b");

function lastClause(text: string): string {
  return text.split(/[,;.\n]|\b(?:and|but|or|nor)\b/).at(-1)!;
}

const NEGATION = "(?:no|nothing|not(?! busy\\b)|dont|[a-z]+n't|neither|avoid|skip|never|without|hate|dislike|refuse|unable|unavailable|" +
  INABILITY.source.replace(/\\b/g, "") + ")";

function hasNegation(clause: string): boolean {
  return new RegExp("\\b" + NEGATION + "\\b").test(clause);
}

const CLASS_TERM = "(?:class(?:es)?|sections?|courses?|lectures?|labs?|seminars?|discussions?|recitations?|tutorials?|workshops?)";
// A negated band or weekday can be a whole wish, as in "no Friday classes done
// by 5". It is not one in "no Friday classes that end by 5".
const END_BY = /^(?:done|out|home|finished|finish|end) by\b/;
const LEADS_INTO_END = /\b(?:(?:that|which)(?: [a-z]+)?|to(?: (?:be|get))?) *$/;

function governsLimit(clause: string, limit: string): boolean {
  if (!hasNegation(clause)) return false;
  return !END_BY.test(limit) || LEADS_INTO_END.test(clause) ||
    !(DAY.test(clause) || BAND_CUES.some(([, band]) => band.test(clause)));
}

function readBands(text: string, draft: PreferenceDraft) {
  const cues = new RegExp(BAND_CUES.map(([, pattern]) => pattern.source).join("|"), "g");
  for (const { word, prefix } of cueContexts(text, cues)) {
    const part = prefix + word;
    const avoid = REFUSAL.test(prefix) || /\b(avoid|no|not|don't|dont|hate|without|skip|neither)\b/.test(part);
    const prefer = /\b(prefer|like|love|only|want|classes in|mornings|afternoons|in the morning|in the afternoon)\b/.test(part);
    if (!avoid && !prefer) continue;
    const [band] = BAND_CUES.find(([, pattern]) => pattern.test(word))!;
    const bands = avoid ? draft.avoidedTimes : draft.preferredTimes;
    bands.push(band);
    if (avoid && band === "morning") bands.push("earlyMorning");
    if (avoid && band === "evening") bands.push("night");
  }
  draft.avoidedTimes = [...new Set(draft.avoidedTimes)];
  draft.preferredTimes = [...new Set(draft.preferredTimes)].filter((band) => !draft.avoidedTimes.includes(band));
}

// Take the entire candidate, even "11:345", so we can explain a rejected time.
const CLOCK_CANDIDATE = /(?:noon|midnight|\d[\d:]*(?: *[ap]\.?m\.?)?\w*)(?![\w:])/;
const QUALIFIER = /(?:in the morning|in the afternoon|in the evening|at night)\b/;
const BOUND_CLOCK = "(" + CLOCK_CANDIDATE.source + ")(?: (" + QUALIFIER.source + "))?";
const LIST_SEPARATOR = /(?:, *(?:(?:and|or|nor) )?| (?:and|or|nor|&) |\/| )/;

function listOf(item: string): string {
  return item + "(?:" + LIST_SEPARATOR.source + item + ")*";
}

const FORMAT_CUES = ["online", "remote", "virtual", "zoom", "in person", "in-person", "on campus", "on-campus", "hybrid", "face to face", "face-to-face"];
const MODIFIERS = listOf("(?:" + FORMAT_CUES.join("|") + "|fully|asynchronous|early|late|morning|midday|afternoon|evening|night)");
const CLASS_NOUN = "(?:class(?:es)?|sections?|courses?)";
const CLASS_PHRASE = "(?:(?:any|a|my) )?(?:" + MODIFIERS + " )?" + CLASS_NOUN;
const NEGATED = "(?:nothing|not|no|avoid|skip|(?:don'?t|do not) want|" + INABILITY.source + ")" +
  "(?: (?:to )?(?:do|take|have|attend|make))?(?: " + CLASS_PHRASE + ")?";
const COMPARISON = "(?:(?:that )?(?:start(?:ing)?|begin(?:ning)?|end(?:ing)?) )?(?:any )?";
const BEFORE = COMPARISON + "(?:earlier than|before)";
const AFTER = COMPARISON + "(?:later than|after)";
const START_CUE = NEGATED + " " + BEFORE + "|start(?:ing)? at|" + AFTER;
const END_CUE = NEGATED + " " + AFTER + "|(?:done|out|home|finished|finish|end) by|" + BEFORE;

// Bare school-day hours like "done by 5" imply PM. Keep explicit 24-hour clocks intact.
function scheduleClock(raw: string, qualifier?: string): string | undefined {
  let clock = raw.toLowerCase().replace(/[\s.]/g, "");
  if (qualifier && /^\d{1,2}(?::\d{1,2})?$/.test(clock)) {
    clock += qualifier === "in the morning" ? "am" : "pm";
  } else if (/^[1-7]$/.test(clock)) {
    clock += "pm";
  }
  return minutesFromClockText(clock) == null ? undefined : clock;
}

function rangeStart(first: string, last: string): string | undefined {
  // Share the suffix in "6:15-6:45am" and "8-10pm", but keep "11-1pm" across noon.
  const period = last.match(/[ap]\.?m\.?$/i)?.[0];
  if (period && /^\d{1,2}(?::\d{1,2})?$/.test(first)) {
    const shared = minutesFromClockText(first + period);
    const end = minutesFromClockText(last);
    if (shared != null && end != null && shared < end) return scheduleClock(first + period);
  }
  return scheduleClock(first);
}

const DAY_LIST = listOf(DAY.source);
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const AMOUNT = new RegExp("(?<!\\.)\\b(\\d+(?:\\.\\d+)?|" + Object.keys(NUMBER_WORDS).join("|") + ") (class(?:es)?|hours?(?: of class(?:es)?)?)\\b", "g");
const PER_DAY = /(?:per day|a day|each day|every day|in a day|in one day|daily|(?:on )?(?:the )?same day)\b/;

const LISTED_CLASSES = "(?:(?:" + MODIFIERS + "|(?:any|my)) )?(?:" + DAY.source + " )?" + CLASS_TERM;
const NEXT_CLASSES = new RegExp("^ *,? *(?:or|nor) " + LISTED_CLASSES + "(?: that| which)? *$");
const BAND_OF_CLASSES = new RegExp("\\b(?:(?:early|late|morning|midday|afternoon|evening|night) )+(?=(?:[a-z-]+ ){0,2}" + CLASS_TERM + "\\b)", "g");

const CLAUSE_BREAK = /[;.\n]|,? *\b(?:and|but)\b|,|:(?!\d)|[()]| [-\u2013]+ | *\u2014 */g;
// Words that open a new request after "and", a comma or other punctuation.
// Anything else continues the list, as in "no Monday and Wednesday labs".
const NEW_REQUEST = new RegExp("^ *(?:(?:also|then|please|ideally|preferably|maybe|so) )*(?:" +
  "(?:i|i'm|i'd|i'll|id|we|my|it|let|prefer|want|need|would|only|just|keep|give|make|anything|everything|any ?time|lunch|free|available|start|begin|(?:end|finish)(?! (?:any )?(?:after|later))|ideally|preferably)\\b|" +
  "(?:done|out|home|finished) by\\b|(?:no|not|nothing|avoid|skip|without)\\b|" +
  "(?:" + FORMAT_CUES.join("|") + ") only\\b|(?:max|at most|up to)\\b|(?:\\d+|one|two|three|four|five|six) (?:class|hour)|" +
  DAY_LIST + " (?:off|free)\\b)");
const BARE_LIMIT = /^ *(?:before|after|earlier|later)\b/;
// "No Mondays or Fridays," is complete, so a limit after the comma is a new wish.
const NO_DAYS = new RegExp("\\bno (?:classes (?:on )?)?" + DAY_LIST + "$");
const PARTICIPLE_LIMIT = /^ *(?:starting|beginning|ending)\b/;

/**
 * Where the clause holding the limit `words` starts in `prefix`. Zero means that
 * nothing in `prefix` separates the limit from the words before it.
 */
function clauseStart(prefix: string, words: string): number {
  const breaks = [...prefix.matchAll(CLAUSE_BREAK)];
  for (let i = breaks.length - 1; i >= 0; i--) {
    const separator = breaks[i]![0].trim();
    const start = breaks[i]!.index + breaks[i]![0].length;
    if (/^[;.]?$/.test(separator) || separator.endsWith("but")) return start;
    const rest = prefix.slice(start) + words;
    if (NEW_REQUEST.test(rest)) return start;
    if (separator === "," && NO_DAYS.test(prefix.slice(0, breaks[i]!.index)) && /^ *(?:classes )?(?:before|after|earlier|later)\b/.test(rest)) return start;
    // "No Fridays, after 10am" is two wishes. "No labs, seminars, after 5pm" is one.
    const previous = breaks[i - 1];
    const wish = prefix.slice(previous ? previous.index + previous[0].length : 0, breaks[i]!.index);
    const separate = separator === "," ? BARE_LIMIT.test(rest) || PARTICIPLE_LIMIT.test(rest) : separator.endsWith("and") && PARTICIPLE_LIMIT.test(rest);
    if (separate && hasNegation(wish)) return start;
  }
  return 0;
}

// "No more than 3 classes a day" caps the day. It does not refuse a later "done by 5".
const DAILY_CAP = new RegExp("\\b(?:no|not|(?:don't|do not) want) more than (?=" + AMOUNT.source + " " + PER_DAY.source + "(.*)$)", "g");

function withoutDailyCap(clause: string, words: string): string {
  return clause.replace(DAILY_CAP, (cap, _amount, _unit, rest: string) =>
    !rest.trim() && (BARE_LIMIT.test(words) || PARTICIPLE_LIMIT.test(words)) ? cap : "up to ");
}

// "I work before 10" gives hours the student is busy, not hours they want.
const BUSY = new RegExp("\\b(?:(?<!not )busy|booked|(?<!\\b(?:after|before|around) )work(?! (?:best|better|well)\\b)|working|practice|rehearsal|shifts?|jobs?|" +
  "(?<!\\bcan )i (?:(?:already|also) )?have (?:an? )?" + CLASS_TERM + ")\\b");

function isCommitment(clause: string, words: string): boolean {
  return BARE_LIMIT.test(words) && BUSY.test(clause.replace(new RegExp(DAY_LIST, "g"), "").split(/,|\b(?:and|but)\b/).at(-1)!);
}

type ClockLimits = Pick<PreferenceDraft, "earliestStart" | "latestEnd">;

function extractBounds(text: string, draft: ClockLimits, notes?: string[]): string {
  // Consume the whole cue once so "nothing after" cannot also match "after".
  const bounds = new RegExp("\\b(?:(" + START_CUE + ")|" + END_CUE + ")\\s+" + BOUND_CLOCK, "g");
  let remaining = "";
  let cursor = 0;
  let skipped = false;
  let negated = false;
  let busy = false;
  for (const match of text.matchAll(bounds)) {
    const [words, start, raw, qualifier] = match;
    const prefix = text.slice(cursor, match.index);
    cursor = match.index + words.length;
    const from = clauseStart(prefix, words);
    const thought = prefix.slice(from).split(NEW_THOUGHT);
    const clause = thought.at(-1)!;
    // "Not before 9 or after 5" shares one negation until a new request begins.
    const unbroken = from === 0 && thought.length === 1 && !/^ *(?:[;.\n]|,? *but\b)/.test(prefix);
    const carried: boolean = (negated && NEXT_CLASSES.test(prefix)) || (skipped && unbroken &&
      (!busy || /^ *,? *(?:and|or|nor)? *$/.test(prefix.replace(new RegExp(DAY_LIST, "g"), ""))));
    const direct = hasNegation(words);
    const commitment = !direct && isCommitment(clause, words);
    busy = commitment || (carried && busy);
    skipped = !direct && (carried || commitment || governsLimit(withoutDailyCap(clause, words), words));
    negated = direct || skipped;
    if (skipped) {
      // Keep bands and explicit days off. A weekday or a band of classes tied to
      // the skipped limit must go with it, or it would cover the whole day or band.
      const tied = new RegExp(DAY.source + "(?!(?:" + LIST_SEPARATOR.source + DAY.source + ")* (?:off|free)\\b)", "g");
      const days = dayNumbers((clause.match(tied) ?? []).join(" ")).map((day) => DAY_SHORT[day]).join(", ");
      notes?.push(`Skipped an unclear time limit at ${raw}${days && " for " + days}.`);
      const kept = clause.replace(tied, "").replace(BAND_OF_CLASSES, "");
      remaining += prefix.slice(0, prefix.length - clause.length) + kept + ",";
      continue;
    }
    const clock = scheduleClock(raw, qualifier);
    const field = start ? "earliestStart" : "latestEnd";
    if (!clock) {
      notes?.push(`Skipped invalid time ${raw}.`);
    } else if (draft[field] && draft[field] !== clock) {
      notes?.push(`Skipped a second ${start ? "start" : "end"} time at ${raw}.`);
    } else {
      draft[field] = clock;
    }
    // A clock limit alone does not express a preference for a whole time band.
    remaining += prefix + ",";
  }
  return remaining + text.slice(cursor);
}

const AMOUNT_GROUP = new RegExp(AMOUNT.source + "(?: (?:and|or|&) " + AMOUNT.source + ")*", "g");
const DAILY_PREFIX = new RegExp("\\b" + PER_DAY.source + "[,:]? (?:(?:max|at most|up to|no more than) )?$");
const DAILY_SUFFIX = new RegExp("^ " + PER_DAY.source);
const LONGER_PERIOD = /^ (?:weekly|(?:per|a|each|every|this|in a|for the) (?:week|term|semester))\b/;

function validClassLimit(count: number) {
  return Number.isInteger(count) && count >= DAILY_CLASS_LIMIT.min && count <= DAILY_CLASS_LIMIT.max;
}

function validHourLimit(hours: number) {
  return hours * 60 >= DAILY_MINUTE_LIMIT.min && hours * 60 <= DAILY_MINUTE_LIMIT.max;
}

function dailyLimits(text: string) {
  const limits: Pick<PreferenceDraft, "maxClassesPerDay" | "maxHoursPerDay"> = {};
  let consumed = 0;
  for (const group of text.matchAll(AMOUNT_GROUP)) {
    // Share a frequency within "2 classes and 4 hours per day". Once used as
    // a suffix it cannot also introduce another amount after a comma.
    const end = group.index + group[0].length;
    const following = text.slice(end);
    const suffix = following.match(DAILY_SUFFIX);
    const daily = suffix || DAILY_PREFIX.test(text.slice(consumed, group.index));
    consumed = end + (suffix?.[0].length ?? 0);
    if (!daily) continue;
    for (const amount of group[0].matchAll(AMOUNT)) {
      if (amount.index + amount[0].length === group[0].length && LONGER_PERIOD.test(following)) continue;
      const [, word, unit] = amount;
      const n = NUMBER_WORDS[word] ?? Number(word);
      if (unit.startsWith("class") && validClassLimit(n)) limits.maxClassesPerDay = n;
      if (unit.startsWith("hour") && validHourLimit(n)) limits.maxHoursPerDay = n;
    }
  }
  return limits;
}

const DAY_CLASSES = "(" + DAY_LIST + ") (?:(" + CLASS_PHRASE + ") )?";
const BOUND_SIDE = BEFORE + "|" + AFTER;
// Leave a following "Mondays off" or "Mondays and Wednesdays before 9" intact.
const NEXT_DAY_REQUEST = DAY_LIST + " (?:" + CLASS_PHRASE + " )?(?:off|free|" + BOUND_SIDE + ")\\b";
const TRAILING_DAYS = DAY.source + "(?:" + LIST_SEPARATOR.source + "(?!" + NEXT_DAY_REQUEST + ")" + DAY.source + ")*";

function dayNumbers(list: string): number[] {
  const days = new Set<number>();
  for (const [word] of list.toLowerCase().matchAll(new RegExp(DAY, "g"))) {
    if (word.startsWith("weekend")) {
      days.add(0);
      days.add(6);
    } else {
      const index = parseDayName(word.slice(0, 3));
      if (index != null) days.add(index);
    }
  }
  return [...days].sort();
}

interface BlockMatch {
  offset: number;
  block: PreferenceDraft["blockedTimes"][number];
}

const COURSE_WISH = "(?:(?:any|a|some|more) )?(?:" + MODIFIERS + " )?" + CLASS_NOUN;
const FORMAT_CONTRAST = new RegExp("(\\b(?:" + FORMAT_CUES.join("|") + "|" + CLASS_NOUN + "),?) not (?:" + FORMAT_CUES.join("|") + ")\\b", "g");
// "I like evening classes" asks for hours. "I like class council" or "I love my
// dance class" names a commitment, so a singular noun must end the phrase.
const WISHED_CLASSES = "(?:(?:any|an?|the|some|more|most|all|my) )*(?:" +
  "(?:" + MODIFIERS + " )?(?:(?:classes|sections|courses|lectures|labs|seminars|discussions)\\b|" +
  "(?:class|section|course)(?=$| (?:on|in|at|during|from|for|every|each|this|that|with)\\b))|" +
  "(?:" + MODIFIERS + "|mornings|afternoons|evenings|nights)$)";
const TAKE = "(?:take|have|attend|get|go to|be in|do|schedule|enroll in|sign up for|register for|start|begin|keep)";
const TAKING = "(?:taking|having|attending|going to)";
// "Take a math class" asks for a class. "Attend my dance class" names a commitment.
const TAKES_SUBJECT = "(?:take|do|schedule|enroll in|sign up for|register for) (?:(?:any|an?|some|more) )?(?:(?!my\\b)[a-z]+ )?" + CLASS_TERM + "$";
const LIKES_CLASSES = new RegExp("\\b(?:like|love|enjoy) (?:(?:to " + TAKE + "|" + TAKING + ") )?" + WISHED_CLASSES);
const LIKES_HOURS = /\bi (?:(?:[a-z]+ly|also|do|just|still) )*(?:like|love|enjoy)(?: to have| having)?$/;
const ACCEPTS = "(?:(?:n't|not) mind|(?:fine|ok|okay|good|happy|comfortable) with)";
const ACCEPTS_CLASSES = new RegExp(ACCEPTS + "(?:$| (?:" + TAKING + " )?" + WISHED_CLASSES + ")");
// "I'd love to swim" is an activity, unlike "I'd love to take classes".
const ACTIVITY = new RegExp("(?:\\b(?:i'd|id|would) (?:(?:really|also) )?(?:like|love)|(?<!\\b" + NEGATION + " (?:really )?)\\bwant) to (?!" + NEGATION + "\\b|(?:be|come)\\b|" +
  TAKE + "(?:$| " + WISHED_CLASSES + ")|" + TAKES_SUBJECT + ")");
const WISH_WORD = "(?:want|like|love|enjoy|prefer|need)";
// A negation counts against a wish only when it governs the wish or the classes.
const GOVERNING_NEGATION = new RegExp("\\b(?:" +
  NEGATION + " (?:(?:really|particularly|ever|actually) )?" + WISH_WORD + "\\b|" +
  WISH_WORD + " (?:(?:to|really) )?" + NEGATION + "\\b|" +
  NEGATION + " (?:fine|ok|okay|good|happy|comfortable) with\\b|" +
  NEGATION + " (?:to )?(?:(?:do|take|have|having|attend|make) )?" + CLASS_PHRASE + "\\b|" +
  NEGATION + "(?: (?:to )?(?:do|take|have|having|attend|make))?(?: on)?$)");
const MISS = /\b(?:(?:don't|dont|do not) want to|can't|cannot|can not) miss (?:my |the )?/i;

function extractRanges(text: string, blocks: BlockMatch[], notes: string[]): string {
  const range = "(" + CLOCK_CANDIDATE.source + ") *(?:to|-|\\u2013|until) *(" + CLOCK_CANDIDATE.source + ")(?: (" + QUALIFIER.source + "))?";
  // Stop the name at a connector so "and Choir Tue 6-8pm" leaves prior wishes intact.
  const label = /(?:my |the )?((?=[a-z])(?:(?!\b(?:and|or|nor|but)\b)[a-z0-9' -]){2,33}?) (?:is |meets |happens |on |from )?/;
  const courseList = listOf(/[a-z]{2,5} *\d{4}[a-z]?\b/.source);
  const busy = "(?:unavailable|not (?:available|free|open))(?: for (?:" + CLASS_PHRASE + "|" + courseList + "))?";
  const unavailable = "(?:i'm |i am |i )?(?:" + NEGATED + "|" + busy + ")";
  const available = /\b(?:available|availability|free|not busy|can (?:only )?(?:take|attend|do|have))\b/;
  const open = /\b(?:i'm|am) open\b|\bis open(?=$| (?:on|for|from|to|until|between|most|any|all|part)\b)/;
  const event = new RegExp("\\b(?:(" + unavailable + ") (?:on )?(?:" + MODIFIERS + " )?|" + label.source + ")?" +
    DAY_CLASSES + "(?:from )?" + range, "gi");
  const courses = new RegExp("\\b" + courseList, "gi");
  const nextRange = new RegExp("^(?:, *(?:and )?| and )(?:on )?" + DAY_LIST + " (?:from )?" + range, "i");
  // In "Tuesdays 6-8pm and Thursdays 6-8pm off" the last word covers the list.
  const timeOffWord = (rest: string) => {
    for (let i = 0; i < MAX_DRAFT_BLOCKED_TIMES; i++) {
      const next = rest.match(nextRange);
      if (!next) break;
      rest = rest.slice(next[0].length);
    }
    return rest.match(/^ (off|free|open)\b(?![ -](?:campus|site)\b)/i)?.[1]!.toLowerCase();
  };
  let previousEnd = 0;
  return text.replace(event, (match, negative, name, list, classes, first, last, period, offset, source) => {
    const prefix = source.slice(previousEnd, offset) + (name ?? "");
    previousEnd = offset + match.length;
    // Commas and conjunctions inside a course list do not start a new request.
    const clause = lastClause(prefix.replace(courses, "course").toLowerCase()).trim();
    // "Online not hybrid" chooses a format. It does not refuse the hours.
    const phrase = (clause + " " + (negative ?? "").toLowerCase()).trim();
    const contrast = phrase.replace(FORMAT_CONTRAST, "$1") !== phrase;
    const request = clause.replace(FORMAT_CONTRAST, "$1");
    const missed = MISS.test(request);
    // "Like" and "love" also name ordinary commitments, so keep their wish forms narrow.
    const wish = !missed && !ACTIVITY.test(request) && (/\b(?:prefer|want)\b|\b(?:i'd|id|would) (?:(?:really|also) )?(?:like|love)\b|\blike (?:to )?(?=(?:avoid|skip|not|no)\b)/.test(request) ||
      new RegExp("\\b" + NEGATION + " (?:like|enjoy)\\b").test(request) ||
      LIKES_CLASSES.test(request) || ACCEPTS_CLASSES.test(request) || LIKES_HOURS.test(request) ||
      new RegExp("\\bneed " + COURSE_WISH + "\\b").test(request) ||
      (!!classes && /\b(?:like|love|need)$/.test(request)));
    const refused = (negative && !contrast) || (wish && GOVERNING_NEGATION.test(request));
    // "I want Tuesdays 6-8pm off" asks for the hours to stay clear.
    const ending = timeOffWord(source.slice(offset + match.length));
    const asks = (ending === "off" && !name) || (wish && !available.test(clause)) || /\b(?:need|keep)$/.test(request);
    const declined = /\b(?:[a-z]+n't|not|never|cannot) (?:really )?(?:want|need|like|have|take|get)\b/.test(phrase);
    const exclusion = ending && asks ? !declined : refused;
    // Leave positive format cues for requestedFormat and keep later block offsets intact.
    const formatWords = contrast ? [name, classes].filter(Boolean).join(" ") : classes;
    const consumed = (!exclusion && formatWords ? ", " + formatWords + "," : ",").padEnd(match.length);
    if (!exclusion) {
      const availability = wish || (ending && declined) || available.test(clause) || open.test(clause) || (!name && classes);
      if (!name || availability) {
        notes.push(availability
          ? "Cannot set availability for part of a day. No block was added for this request."
          : "Skipped an unlabeled range. Name a commitment or say 'no classes' to block it.");
        return consumed;
      }
    }
    const qualifier = period?.toLowerCase();
    const start = qualifier ? scheduleClock(first, qualifier) : rangeStart(first, last);
    const end = scheduleClock(last, qualifier);
    const block = {
      label: exclusion ? "No classes" : name.trim().replace(new RegExp("^.*?" + MISS.source, "i"), "").replace(/^(?:i have|i've got)\s+/i, ""),
      days: dayNumbers(list),
      start: start ?? first,
      end: end ?? last,
    };
    blocks.push({ offset, block });
    return consumed;
  });
}

interface Exclusion {
  offset: number;
  end: number;
  days: number[];
  side: string;
  before: boolean;
  time?: string;
  period?: string;
  words: string;
}

function extractExclusions(text: string, blocks: BlockMatch[], notes: string[]): string {
  // A missing clock still belongs to the partial day. Otherwise "no classes
  // on Friday after" would turn into a whole day off.
  const leading = "(?:on )?(?:" + MODIFIERS + " )?" + DAY_CLASSES;
  const bound = "(?:" + leading + ")?(" + BOUND_SIDE + ")\\b(?: " + BOUND_CLOCK + ")?(?: on (" + TRAILING_DAYS + "))?";
  const off = DAY_LIST + " (?:off|free)\\b";
  const segment = new RegExp("(?:\\b(" + NEGATED + ") |(,? (?:and|or|nor) |, *))(?:" + bound + "|" + off + ")", "g");
  const parts: Exclusion[] = [];
  let cue: string | undefined;
  let end = 0;
  for (const match of text.matchAll(segment)) {
    const [words, negated, separator, lead, , side, time, period, trail] = match;
    if (negated || match.index !== end) cue = negated;
    if (!cue) continue;
    end = match.index + words.length;
    if (!side) continue; // A day off breaks weekday sharing.

    const previous = parts.at(-1);
    const connected = separator && previous?.end === match.index;
    let days = dayNumbers([lead, trail].filter(Boolean).join(" "));
    const before = /earlier|before/.test(side);
    const alternative = separator && /(?:or|nor) /.test(separator);
    const sharesDays = connected && (!separator.includes(",") || alternative);
    // "Start after 10" is a new request. A connected alternative or a parallel
    // phrase like "starting before 9 and starting after 5" keeps the negation.
    const continuedStart = sharesDays && (alternative || /^(?:starting|beginning) /.test(side));
    // "End before 5" is likewise a new request unless "or" or "nor" continues.
    const newStart = !before && /^(?:start|begin)/.test(side) && !continuedStart;
    const newEnd = before && /^(?:that )?end/.test(side) && !alternative;
    if (separator && !days.length && (newStart || newEnd)) {
      cue = undefined;
      continue;
    }
    // A comma breaks sharing in either direction, except for an explicit
    // alternative (", or" or ", nor"). Only trailing days can reach backward.
    if (sharesDays) {
      if (!days.length) days = previous.days;
      else if (!lead && !previous.days.length) previous.days = days;
    }
    // Keep opposite global limits together so "ideally" applies to both.
    // Repeating a direction ("nothing after 5 and after 9") starts a new wish.
    // After a weekday limit, a repeated direction does not clearly carry the
    // negation, so report it. "Or" and "nor" continue it, and so does "and after".
    const continues = before ? alternative : /\b(?:and|or|nor)\b/.test(separator ?? "");
    const repeats = previous?.before === before;
    const restated = repeats && previous!.days.length > 0 && !continues;
    let globalWords = words;
    if (restated && !days.length && separator) {
      notes.push(`Skipped an unclear time limit${time ? " at " + time : ""}.`);
      globalWords = ",";
    } else if (separator && !restated && (!previous || previous.days.length || !repeats)) {
      const join = connected && !previous.days.length ? " or " : separator;
      globalWords = join + cue + " " + words.slice(separator.length);
    }
    parts.push({ offset: match.index, end, days, side, time, period, before, words: globalWords });
  }

  let remaining = "";
  let cursor = 0;
  for (const part of parts) {
    remaining += text.slice(cursor, part.offset);
    cursor = part.end;
    if (!part.days.length) {
      remaining += part.words;
      continue;
    }
    remaining += ",";
    const clock = part.time && scheduleClock(part.time, part.period);
    if (!clock) {
      const names = part.days.map((day) => DAY_SHORT[day]).join(", ");
      const reason = part.time ? "invalid time " + part.time : "missing time after '" + part.side + "'";
      notes.push(`Skipped ${names} restriction (${reason}).`);
      continue;
    }
    blocks.push({
      offset: part.offset,
      block: {
        label: "No classes",
        days: part.days,
        start: part.before ? "00:00" : clock,
        end: part.before ? clock : "midnight",
      },
    });
  }
  return remaining + text.slice(cursor);
}

function requestedDaysOff(text: string): number[] {
  const prefix = /\b(?:(?:no|without|don't have|dont have) class(?:es)?(?: on)?|nothing on|skip|free|no) /;
  const suffix = / (?:off|free|without classes|(?:so )?(?:i )?(?:need|want) (?:them|it) off)\b/;
  const requests = new RegExp(prefix.source + "(" + DAY_LIST + ")|(" + DAY_LIST + ")" + suffix.source, "g");
  const lists = Array.from(text.matchAll(requests), (match) => match[1] ?? match[2]);
  return dayNumbers(lists.join(" "));
}

function requestedFormat(text: string): PreferenceDraft["format"] {
  const formats = new Set<NonNullable<PreferenceDraft["format"]>>();
  const cues = new RegExp("\\b(?:" + GROUND_CUES.format.join("|") + ")\\b", "g");
  // "I don't want to take online" and "no classes online" both refuse the format.
  const excluded = new RegExp("\\b" + NEGATION + "(?: (?:want|like|love|prefer|enjoy|have|having|take|taking|do|doing|attend|attending|be|being|to|in|on|" +
    "available|interested in|a fan of|any|all|my|fully|asynchronous|" + CLASS_TERM + "))* $");
  // Connectors within a weekday list must not split "no Monday and Wednesday online classes".
  const withoutDays = text.replace(new RegExp("\\b(?:on )?" + DAY_LIST + " (?:(?:or|nor) )?", "g"), "");
  for (const { word, prefix } of cueContexts(withoutDays, cues)) {
    if (REFUSAL.test(prefix) || excluded.test(prefix)) continue;
    if (word === "on campus" && /\bdays $/.test(prefix)) continue;
    if (word === "hybrid") formats.add("hybrid");
    else if (/^(online|remote|virtual|zoom)$/.test(word)) formats.add("online");
    else formats.add("inPerson");
  }
  // A single format cannot represent a choice between multiple alternatives.
  return formats.size === 1 ? [...formats][0] : undefined;
}

interface BlockOffer {
  id: string;
  description: string;
  warning: string;
  action: string;
}

export interface PreferenceRead {
  preferences: SchedulePreferences;
  summary: string[];
  offers: BlockOffer[];
}

export function interpretPreferences(description: string, base: SchedulePreferences = emptyPreferences()): PreferenceRead & { draft: PreferenceDraft } {
  const draft = emptyDraft();
  const descriptionText = plainText(description).replace(/[^\S\n]+/g, " ").replace(/[!?]+/g, ".");
  const blocks: BlockMatch[] = [];
  const remaining = extractRanges(descriptionText, blocks, draft.notes);
  const globalText = extractExclusions(remaining.toLowerCase(), blocks, draft.notes);
  draft.blockedTimes = blocks.sort((a, b) => a.offset - b.offset).map(({ block }) => block);
  const text = extractBounds(" " + globalText + " ", draft, draft.notes);
  readBands(text, draft);
  draft.daysOff = requestedDaysOff(text);

  if (mentionsCue(text, GROUND_CUES.layout.filter((cue) => cue !== "each day" && cue !== "every day"))) {
    if (/spread|evenly|all week/.test(text)) draft.layout = "spreadOut";
    else draft.layout = "fewerDays";
  }
  Object.assign(draft, dailyLimits(text));
  if (mentionsCue(text, GROUND_CUES.breaks)) {
    if (/walk|between building|travel|time to get/.test(text)) draft.breaks = "timeToWalk";
    else draft.breaks = "avoidBackToBack";
  }
  if (mentionsCue(text, GROUND_CUES.lunch)) draft.wantsLunchBreak = true;
  draft.format = requestedFormat(text);
  if (mentionsCue(text, GROUND_CUES.seats)) {
    if (/waitlist|wait list|wait-list/.test(text)) draft.seats = "waitlistOK";
    else draft.seats = "openSeatsOnly";
  }

  const dayName = (index: number) => WEEKDAYS[index]!;
  const grounded = groundDraft({
    ...draft,
    daysOff: draft.daysOff.map(dayName),
    blockedTimes: draft.blockedTimes.map((block) => ({ ...block, days: block.days.map(dayName) })),
  }, globalText);
  draft.timeLimitsAreFlexible = grounded.timeLimitsAreFlexible;
  draft.daysOffAreRequired = grounded.daysOffAreRequired;
  const { preferences, appliedStart, appliedEnd, conflict, addedBlocks, blockNotes, offers } = mergeDraft(grounded, base, "description");

  const summary = draft.notes;
  const titles = (bands: TimeBand[]) => TIME_BANDS.filter((band) => bands.includes(band)).map((band) => TIME_BAND_RANGE[band].title).join(", ");
  if (draft.preferredTimes.length) summary.push("Prefer " + titles(draft.preferredTimes));
  if (draft.avoidedTimes.length) summary.push("Avoid " + titles(draft.avoidedTimes));
  if (appliedStart && preferences.earliestStart) {
    summary.push(`No classes before ${timeLabel(preferences.earliestStart.minutes)}`);
  }
  if (appliedEnd && preferences.latestEnd) {
    summary.push(`Done by ${timeLabel(preferences.latestEnd.minutes)}`);
  }
  if (conflict) summary.push(appliedStart ? "Time limits conflict. Skipped the end time." : "Time limits conflict. Kept the saved times.");
  if (draft.daysOff.length) summary.push("Days off noted");
  if (addedBlocks) summary.push(`${addedBlocks} blocked time${addedBlocks === 1 ? "" : "s"}`);
  summary.push(...blockNotes);
  if (draft.format) summary.push(draft.format === "inPerson" ? "In person" : draft.format === "online" ? "Online" : "Hybrid");
  if (draft.wantsLunchBreak) summary.push("Lunch break");
  if (draft.maxClassesPerDay) summary.push(`Up to ${draft.maxClassesPerDay} ${draft.maxClassesPerDay === 1 ? "class" : "classes"} a day`);
  if (draft.maxHoursPerDay) summary.push(`Up to ${draft.maxHoursPerDay} ${draft.maxHoursPerDay === 1 ? "hour" : "hours"} a day`);
  if (draft.layout) summary.push(draft.layout === "fewerDays" ? "Fewer days" : "Spread out");
  if (draft.breaks) summary.push(draft.breaks === "timeToWalk" ? "Time to walk" : "Avoid back-to-back classes");
  if (draft.seats) summary.push(draft.seats === "openSeatsOnly" ? "Open seats only" : "Waitlist OK");
  if (!summary.length) summary.push("Nothing specific was recognized. Try “no classes before 10am, Fridays off, lunch break”.");
  return { preferences, draft, summary, offers };
}

/** Only strengthen the specific saved block the user agreed to change. */
export function confirmBlock(read: PreferenceRead, id: string): PreferenceRead {
  const offer = read.offers.find((item) => item.id === id);
  if (!offer) return read;
  const blockedTimes = read.preferences.blockedTimes.map((block) =>
    block.id === id ? { ...block, isEnabled: true, strength: "required" as const } : block,
  );
  return {
    preferences: { ...read.preferences, blockedTimes },
    summary: read.summary.map((note) => note === offer.warning ? `${offer.description} is now required.` : note),
    offers: read.offers.filter((item) => item !== offer),
  };
}

const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export interface ScheduleDraftBlockedTime {
  label: string;
  days: string[];
  start: string;
  end: string;
}

/** What the model understood. Every field is optional: only what the student said comes back. */
export interface SchedulePreferencesDraft {
  preferredTimes?: TimeBand[];
  avoidedTimes?: TimeBand[];
  earliestStart?: string;
  latestEnd?: string;
  timeLimitsAreFlexible?: boolean;
  daysOff?: string[];
  daysOffAreRequired?: boolean;
  layout?: "fewerDays" | "spreadOut";
  maxClassesPerDay?: number;
  maxHoursPerDay?: number;
  breaks?: "avoidBackToBack" | "timeToWalk";
  wantsLunchBreak?: boolean;
  blockedTimes?: ScheduleDraftBlockedTime[];
  format?: "inPerson" | "online" | "hybrid";
  seats?: "openSeatsOnly" | "waitlistOK";
}

/** The most blocked times taken from one description. */
export const MAX_DRAFT_BLOCKED_TIMES = 8;

export type AssistantAvailability = "available" | "deviceNotEligible" | "notEnabled" | "notReady" | "unsupportedLanguage" | "unavailable";

export type AssistantFailure =
  | { kind: "emptyDescription" }
  | { kind: "descriptionTooLong" }
  | { kind: "guardrail" }
  | { kind: "contextTooLarge" }
  | { kind: "unsupportedLanguage" }
  | { kind: "busy" }
  | { kind: "timedOut" }
  | { kind: "nothingFound" }
  | { kind: "failed"; detail: string }
  | { kind: "unavailable"; availability: AssistantAvailability };

/**
 * Reads a time the way the model writes it (`18:00`, `6:30 pm`, `6pm`, `1800`, `noon`)
 * into minutes after midnight. `24:00` and `midnight` are the end of the day.
 */
export function minutesFromClockText(text: string): number | null {
  let s = text.toLowerCase().replace(/[\s.]/g, "");
  if (s === "noon") return 12 * 60;
  if (s === "midnight") return 24 * 60;
  let meridiem: boolean | null = null;
  if (s.endsWith("am")) {
    meridiem = false;
    s = s.slice(0, -2);
  } else if (s.endsWith("pm")) {
    meridiem = true;
    s = s.slice(0, -2);
  }
  if (!s) return null;
  let hour: number;
  let minute = 0;
  const colon = s.indexOf(":");
  if (colon >= 0) {
    if (!/^\d{1,2}:\d{1,2}$/.test(s)) return null;
    hour = Number(s.slice(0, colon));
    minute = Number(s.slice(colon + 1));
  } else if (s.length >= 3 && s.length <= 4 && /^\d+$/.test(s)) {
    const number = Number(s);
    hour = Math.floor(number / 100);
    minute = number % 100;
  } else if (/^\d{1,2}$/.test(s)) {
    hour = Number(s);
  } else {
    return null;
  }
  if (hour < 0 || hour > 24 || minute < 0 || minute >= 60) return null;
  if (meridiem != null) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem && hour < 12) hour += 12;
    if (!meridiem && hour === 12) hour = 0;
  }
  const total = hour * 60 + minute;
  return total <= 24 * 60 ? total : null;
}

export function draftIsEmpty(draft: SchedulePreferencesDraft): boolean {
  return (
    !(draft.preferredTimes ?? []).length &&
    !(draft.avoidedTimes ?? []).length &&
    draft.earliestStart == null &&
    draft.latestEnd == null &&
    !(draft.daysOff ?? []).length &&
    draft.layout == null &&
    draft.maxClassesPerDay == null &&
    draft.maxHoursPerDay == null &&
    draft.breaks == null &&
    draft.wantsLunchBreak !== true &&
    !(draft.blockedTimes ?? []).length &&
    draft.format == null &&
    draft.seats == null
  );
}

export function draftFilledCount(draft: SchedulePreferencesDraft): number {
  let n = 0;
  if ((draft.preferredTimes ?? []).length) n += 1;
  if ((draft.avoidedTimes ?? []).length) n += 1;
  if (draft.earliestStart != null) n += 1;
  if (draft.latestEnd != null) n += 1;
  if ((draft.daysOff ?? []).length) n += 1;
  if (draft.layout != null) n += 1;
  if (draft.maxClassesPerDay != null || draft.maxHoursPerDay != null) n += 1;
  if (draft.breaks != null) n += 1;
  if (draft.wantsLunchBreak === true) n += 1;
  n += (draft.blockedTimes ?? []).length;
  if (draft.format != null) n += 1;
  if (draft.seats != null) n += 1;
  return n;
}

function weekdayMask(days: readonly string[]): number {
  let mask = 0;
  for (const day of days) {
    const index = WEEKDAY_INDEX[day];
    if (index != null) mask |= 1 << index;
  }
  return mask;
}

/**
 * `base` with this draft's wishes applied. Fields the draft leaves out keep their values.
 * Times that can't be read, blocks without days, and values out of range are dropped.
 */
export function applyDraft(draft: SchedulePreferencesDraft, base: SchedulePreferences): SchedulePreferences {
  return mergeDraft(draft, base, "model").preferences;
}

function mergeDraft(draft: SchedulePreferencesDraft, base: SchedulePreferences, source: "model" | "description") {
  let p = normalizePreferences(base);
  for (const time of draft.preferredTimes ?? []) p = setBandPreference(p, time, "prefer");
  for (const time of draft.avoidedTimes ?? []) p = setBandPreference(p, time, "avoid");

  const strength = draft.timeLimitsAreFlexible === true ? "preferred" : "required";
  const start = draft.earliestStart != null ? minutesFromClockText(draft.earliestStart) : null;
  const end = draft.latestEnd != null ? minutesFromClockText(draft.latestEnd) : null;
  const earliest = start != null && start < 1440 ? start : null;
  const latest = end != null && end > 0 ? end : null;
  // Compare the proposed pair together so a valid replacement can move both ends.
  // With no saved limits, keep Swift's valid start and discard a contradictory end.
  const conflict = (earliest != null || latest != null) &&
    (earliest ?? p.earliestStart?.minutes ?? 0) >= (latest ?? p.latestEnd?.minutes ?? 1440);
  const appliedStart = earliest != null && (!conflict || (!p.earliestStart && !p.latestEnd));
  const appliedEnd = latest != null && !conflict;
  if (appliedStart) p.earliestStart = { minutes: earliest, strength };
  if (appliedEnd) p.latestEnd = { minutes: latest, strength };

  if ((draft.daysOff ?? []).length) {
    p.daysOff = weekdayMask(draft.daysOff ?? []);
    p.daysOffStrength = draft.daysOffAreRequired === true ? "required" : "preferred";
  }
  if (draft.layout === "fewerDays" || draft.layout === "spreadOut") p.dayLayout = draft.layout;
  if (draft.maxClassesPerDay != null && validClassLimit(draft.maxClassesPerDay)) p.maxClassesPerDay = draft.maxClassesPerDay;
  if (draft.maxHoursPerDay != null && validHourLimit(draft.maxHoursPerDay)) p.maxMinutesPerDay = Math.round(draft.maxHoursPerDay * 60);
  if (draft.breaks === "avoidBackToBack") p.breaks = "avoidBackToBack";
  if (draft.breaks === "timeToWalk") {
    p.breaks = "atLeast";
    p.minimumBreakMinutes = 15;
    p.minimumBreakStrength = "preferred";
  }
  if (draft.wantsLunchBreak === true && p.lunch == null) p.lunch = { start: 11 * 60 + 30, end: 14 * 60, minutes: 30 };
  const savedBlocks = p.blockedTimes.length;
  const blockNotes: string[] = [];
  const offers: BlockOffer[] = [];
  const blocks = draft.blockedTimes ?? [];
  for (const block of blocks.slice(0, MAX_DRAFT_BLOCKED_TIMES)) {
    const start = minutesFromClockText(block.start);
    let end = minutesFromClockText(block.end);
    // Model drafts can lose the original clock syntax. For typed requests
    // only a bare hour can be ambiguous, never an explicit 07:00 or 0700.
    const ambiguous = source === "model" ? !/[ap]\.?m\.?$/i.test(block.end) : /^(?:[1-9]|1[01])$/.test(block.end);
    if (ambiguous && start != null && end != null && end < start && end < 12 * 60) end += 12 * 60;
    const days = weekdayMask(block.days);
    if (!days || start == null || end == null || end <= start) {
      blockNotes.push(`Skipped invalid time range for ${block.label} (${block.start} to ${block.end}).`);
      continue;
    }
    const label = block.label.trim() || "Blocked time";
    const duplicate = p.blockedTimes.find((existing) =>
      existing.label.toLowerCase() === label.toLowerCase() && existing.days === days && existing.start === start && existing.end === end,
    );
    if (duplicate) {
      if (duplicate.isEnabled && duplicate.strength === "required") {
        blockNotes.push(`Skipped duplicate time for ${label}.`);
      } else if (!offers.some((offer) => offer.id === duplicate.id)) {
        const weekdays = dayIndices(days).map((day) => DAY_SHORT[day]).join(", ");
        const description = `${duplicate.label} (${weekdays}, ${timeLabel(start)} to ${end === 1440 ? "midnight" : timeLabel(end)})`;
        const state = duplicate.isEnabled ? "only preferred" : "turned off";
        const warning = `${description} is ${state}. This restriction is not enforced until you confirm.`;
        const action = duplicate.isEnabled ? "Make required" : duplicate.strength === "required" ? "Enable" : "Enable and require";
        offers.push({ id: duplicate.id, description, warning, action });
        blockNotes.push(warning);
      }
      continue;
    }
    p.blockedTimes.push({
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `block-${p.blockedTimes.length + 1}`,
      label,
      days,
      start,
      end,
      strength: "required",
      isEnabled: true,
    });
  }
  if (draft.format) p.format = draft.format;
  if (draft.seats === "openSeatsOnly") p.seats = "openOnly";
  if (draft.seats === "waitlistOK") p.seats = "waitlistOK";
  const preferences = normalizePreferences(p);
  const addedBlocks = preferences.blockedTimes.length - savedBlocks;
  if (blocks.length > MAX_DRAFT_BLOCKED_TIMES) blockNotes.push(`Only the first ${MAX_DRAFT_BLOCKED_TIMES} ranges were read.`);
  if (preferences.blockedTimes.length < p.blockedTimes.length) blockNotes.push("Skipped extra times because the schedule is at its limit.");
  return { preferences, appliedStart, appliedEnd, conflict, addedBlocks, blockNotes, offers };
}

const GROUND_CUES = {
  format: FORMAT_CUES,
  seats: ["seat", "waitlist", "wait list", "wait-list", "capacity", "full class", "full section", "open section", "open class", "closed class"],
  breaks: ["back to back", "back-to-back", "walk", "between class", "between building", "break between", "gap", "rush", "far apart", "time to get", "travel"],
  lunch: ["lunch", "meal", " eat "],
  layout: ["few days", "fewer days", "fewest days", "spread", "evenly", "compact", "long weekend", "bunch", "pack ", "cram", "consolidat", "every day", "each day", "all week", "days a week", "days per week", "days on campus"],
  noClassesOn: ["no class on", "no classes on", "nothing on"],
  firm: ["must", "have to", "has to", "need to", "i need", "can't", "can’t", "cannot", "can not", "no way", "never", "always", "required", "i work", "my job", "my shift", "shifts", "only available"],
  soft: ["ideally", "prefer", "if possible", "if i can", "if it's possible", "would like", "i'd like", "i’d like", "id like", "rather", "hopefully", "try to", "nice if", "would be nice", "wish"],
};

function mentionsCue(text: string, cues: readonly string[]): boolean {
  return cues.some((cue) => text.includes(cue));
}

function draftClauses(text: string): string[] {
  // Keep "I need" and "off" together through a coordinated list of days.
  const joinedDays = text.replace(new RegExp(DAY_LIST, "g"), (list) => list.replace(/,| and /g, " "));
  let parts = [joinedDays.replace(/([ap])\.m\b/g, "$1m")];
  for (const separator of [",", ";", ".", "\n", " and ", " but "]) {
    parts = parts.flatMap((part) => part.split(separator));
  }
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

const ENGLISH_WORDS = new Set(
  "a an the i you we they my no not before after class classes day off friday fridays monday mondays tuesday tuesdays wednesday thursday thursdays work like ideally nothing more than hours hour each per and or to of in on for with have has can cannot lunch break robotics club".split(" "),
);

/**
 * Whether `text` is English, the language the grounding cues are written in.
 * Accented text with too few English words is left to the model (NLLanguageRecognizer's gate).
 */
export function isEnglish(text: string): boolean {
  const lower = text.toLowerCase();
  const words = lower.split(/[^a-z0-9'’]+/).filter(Boolean);
  if (!words.length) return true;
  let english = 0;
  for (const word of words) if (ENGLISH_WORDS.has(word.replace(/['’]/g, ""))) english += 1;
  const accented = /[áéíóúñü¿¡àèìòùâêîôûäëïöüç]/.test(lower);
  const share = english / words.length;
  if (accented && share < 0.4) return false;
  return share >= 0.4 || !accented;
}

/** Drops answers the student's own words give no sign of. Non-English descriptions are left alone. */
export function groundDraft(draft: SchedulePreferencesDraft, description: string): SchedulePreferencesDraft {
  if (!isEnglish(description)) return draft;
  const text = ` ${plainText(description).toLowerCase()} `;
  const copy: SchedulePreferencesDraft = {
    ...draft,
    preferredTimes: draft.preferredTimes ? [...draft.preferredTimes] : undefined,
    avoidedTimes: draft.avoidedTimes ? [...draft.avoidedTimes] : undefined,
    daysOff: draft.daysOff ? [...draft.daysOff] : undefined,
    blockedTimes: draft.blockedTimes?.map((block) => ({ ...block, days: [...block.days] })),
  };
  if (!mentionsCue(text, GROUND_CUES.format)) copy.format = undefined;
  if (!mentionsCue(text, GROUND_CUES.seats)) copy.seats = undefined;
  if (!mentionsCue(text, GROUND_CUES.breaks)) copy.breaks = undefined;
  if (!mentionsCue(text, GROUND_CUES.lunch)) copy.wantsLunchBreak = undefined;
  if (!mentionsCue(text, GROUND_CUES.layout)) copy.layout = undefined;
  const limits = dailyLimits(text);
  if (copy.maxClassesPerDay !== limits.maxClassesPerDay) copy.maxClassesPerDay = undefined;
  if (copy.maxHoursPerDay !== limits.maxHoursPerDay) copy.maxHoursPerDay = undefined;
  const clauses = draftClauses(text);
  const agrees = (clock: string, kept?: string) => kept == null || minutesFromClockText(clock) === minutesFromClockText(kept);
  // Follow the same first valid start and end as the reader. A day off or
  // an ignored clock in another clause cannot make a soft limit required.
  const clocks: ClockLimits = {};
  const limitClauses: { clause: string; side: "start" | "end" }[] = [];
  copy.daysOffAreRequired = false;
  for (const clause of clauses) {
    const found: ClockLimits = {};
    const remaining = extractBounds(clause, found);
    if (requestedDaysOff(remaining).length && (mentionsCue(clause, GROUND_CUES.firm) || mentionsCue(clause, GROUND_CUES.noClassesOn))) {
      copy.daysOffAreRequired = true;
    }
    // A clause on its own can lose a negation, so trust only clocks in the draft.
    if (found.earliestStart && !clocks.earliestStart && agrees(found.earliestStart, draft.earliestStart)) {
      clocks.earliestStart = found.earliestStart;
      limitClauses.push({ clause, side: "start" });
    }
    if (found.latestEnd && !clocks.latestEnd && agrees(found.latestEnd, draft.latestEnd)) {
      clocks.latestEnd = found.latestEnd;
      limitClauses.push({ clause, side: "end" });
    }
  }
  // Drop what the merge would ignore: an unreadable clock, a start of 24:00,
  // an end of 0:00, or an end that conflicts with the start.
  const start = clocks.earliestStart != null ? minutesFromClockText(clocks.earliestStart) : null;
  const end = clocks.latestEnd != null ? minutesFromClockText(clocks.latestEnd) : null;
  const startKept = start != null && start < 1440;
  const endKept = end != null && end > 0 && !(startKept && start >= end);
  const counted = limitClauses.filter(({ side }) => (side === "start" ? startKept : endKept));
  copy.timeLimitsAreFlexible = counted.length > 0 && counted.every(({ clause }) => mentionsCue(clause, GROUND_CUES.soft) && !mentionsCue(clause, GROUND_CUES.firm));
  return copy;
}

export function assistantAvailabilityNote(state: AssistantAvailability): string | null {
  switch (state) {
    case "available":
      return null;
    case "deviceNotEligible":
      return "Apple Intelligence isn’t available on this device, but the survey below still works.";
    case "notEnabled":
      return "Turn on Apple Intelligence in Settings to describe your week in your own words. The survey below works without it.";
    case "notReady":
      return "Apple Intelligence isn’t ready yet. Try again later; the survey below works in the meantime.";
    case "unsupportedLanguage":
      return "Apple Intelligence doesn’t support your language yet, but the survey below still works.";
    case "unavailable":
      return "Apple Intelligence isn’t available right now, but the survey below still works.";
  }
}

export function assistantFailureMessage(failure: AssistantFailure): string {
  switch (failure.kind) {
    case "unavailable":
      return assistantAvailabilityNote(failure.availability) ?? "Apple Intelligence isn’t available right now.";
    case "emptyDescription":
      return "Describe the schedule you want first.";
    case "descriptionTooLong":
      return "That’s a lot to read at once. Try describing the most important things in a few sentences.";
    case "guardrail":
      return "Apple Intelligence couldn’t use that description. Try rephrasing it, or fill in the survey yourself.";
    case "contextTooLarge":
      return "That description is too long for Apple Intelligence. Shorten it, or fill in the survey yourself.";
    case "unsupportedLanguage":
      return "Apple Intelligence can’t read that language yet. Try English, or fill in the survey yourself.";
    case "busy":
      return "Apple Intelligence is busy right now. Try again in a moment.";
    case "timedOut":
      return "Apple Intelligence took too long. Try a shorter description, or fill in the survey yourself.";
    case "nothingFound":
      return "Couldn’t find any schedule wishes in that. Try mentioning times, days or commitments, like “no classes before 10” or “work Tuesdays 1-5”.";
    case "failed":
      return "Something went wrong reading that. Try again, or fill in the survey yourself.";
  }
}
