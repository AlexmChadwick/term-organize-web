/** Text shown to users is counted in extended grapheme clusters. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Catalog search compares many short ASCII words on every keystroke. Index
// those strings directly, without allocating a segment array for each one.
export function graphemes(text: string): string | string[] {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

export function graphemePrefix(text: string, length: number): string {
  const units = graphemes(text);
  return typeof units === "string" ? units.slice(0, length) : units.slice(0, length).join("");
}

/** Case-insensitive identity, retaining accents and distinctions between names. */
export function caseKey(text: string): string {
  return text.normalize().toLowerCase().replaceAll("ς", "σ");
}

/** Accent-insensitive Latin search. Other scripts need their vowel signs and marks. */
export function foldSearch(text: string): string {
  return caseKey(text.normalize("NFKD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1"));
}

/** A single ideograph or Hangul syllable can be an entire name. */
export function isSearchPrefix(text: string, length = graphemes(text).length): boolean {
  return length >= 2 || /[\p{Ideographic}\p{Script=Hangul}]/u.test(text);
}

/** Reuse the runtime locale's numeric ordering for user-facing lists. */
export const compareLabels = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
