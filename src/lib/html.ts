/**
 * Minimal HTML helpers for Banner fragments and catalog pages.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Web port of Core/Banner/HTMLText.swift.
 */

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  eacute: "é",
  egrave: "è",
  aacute: "á",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  ntilde: "ñ",
  ccedil: "ç",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  middot: "·",
  bull: "•",
  times: "×",
  frac12: "½",
};

export function decodeEntities(input: string): string {
  if (!input.includes("&")) return input;
  // Match a complete reference within Swift's 12-character window. Unknown
  // names and invalid Unicode scalars must survive both decoding passes.
  return input.replace(/&([a-z0-9]{1,10}|#\d{1,9}|#x[\da-f]{1,8});/gi, (raw, entity: string) => {
    const key = entity.toLowerCase();
    if (!key.startsWith("#")) return Object.hasOwn(NAMED, key) ? NAMED[key]! : raw;
    const value = key.startsWith("#x") ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return raw;
    return String.fromCodePoint(value);
  });
}

export function plainText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/p>/gi, "\n");
  s = s.replace(/<[^>]*>/g, "");
  s = decodeEntities(decodeEntities(s));
  const lines = s.split(/\r\n|[\r\n\u0085\u2028\u2029]/).map((line) => line.replace(/[ \t\u00A0]+/g, " ").trim());
  const result: string[] = [];
  for (const line of lines) {
    if (line === "" && (result.length === 0 || result[result.length - 1] === "")) continue;
    result.push(line);
  }
  return result.join("\n").trim();
}

function captures(pattern: RegExp, text: string): string[] {
  const out: string[] = [];
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  for (const match of text.matchAll(re)) {
    if (match[1] != null) out.push(match[1]);
  }
  return out;
}

export function tableRows(html: string): string[][] | null {
  const bodyStart = html.search(/<tbody/i);
  if (bodyStart < 0) return null;
  const openEnd = html.indexOf(">", bodyStart);
  if (openEnd < 0) return null;
  const bodyEnd = html.toLowerCase().indexOf("</tbody>", openEnd);
  if (bodyEnd < 0) return null;
  const body = html.slice(openEnd + 1, bodyEnd);
  return captures(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, body).map((row) =>
    captures(/<td[^>]*>([\s\S]*?)<\/td>/gi, row).map(plainText),
  );
}

/** Anchor href + inner HTML, in document order. */
export function linksIn(html: string): { href: string; label: string }[] {
  const out: { href: string; label: string }[] = [];
  const re = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(re)) {
    const href = match[1] ?? match[2] ?? match[3] ?? "";
    out.push({ href, label: match[4] ?? "" });
  }
  return out;
}
