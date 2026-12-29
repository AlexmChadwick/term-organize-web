/**
 * Local fallback for fields outside Helvetica's WinAnsi character set.
 * Canvas shapes the complete field using system font fallback. Keep a
 * selectable Unicode text layer over the image for readers and re-import.
 */
import bidiFactory from "bidi-js";
import {
  PDFHexString, TextRenderingMode, beginText, endText, moveText,
  popGraphicsState, pushGraphicsState, setCharacterSqueeze, setFontAndSize,
  setTextRenderingMode, showText, type PDFPage,
} from "pdf-lib";
import { graphemes } from "./unicode";

const bidi = bidiFactory();
const SCALE = 4;
const SIZE = 12;

async function makeCanvas(width: number, height: number) {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return { canvas, ctx: canvas.getContext("2d") };
  }
  // Node tests use the same canvas implementation as the PDF reader.
  const specifier = "@napi-rs/canvas";
  const { createCanvas }: typeof import("@napi-rs/canvas") =
    await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier);
  const canvas = createCanvas(width, height);
  return { canvas, ctx: canvas.getContext("2d") };
}

function selectableText(page: PDFPage, text: string, x: number, y: number, width: number) {
  // PDF text is stored in visual order. Readers apply bidi on extraction.
  const levels = bidi.getEmbeddingLevels(text);
  const visual = bidi.getReorderedString(text, levels);
  // Keep direction-sensitive marks with their word. Some PDF readers skip
  // standalone format characters, or give isolated vowel signs zero width.
  const units = visual.split(/(\s+)/).flatMap((word) =>
    /[\p{Script=Arabic}\p{Script=Hebrew}\p{Join_Control}]/u.test(word) ? [word] : [...graphemes(word)],
  );
  // Use printable single-byte character codes, grouping very long fields.
  const step = Math.ceil(units.length / 94);
  const mappings: string[] = [];
  let codes = "";
  for (let i = 0; i < units.length;) {
    const code = (33 + mappings.length).toString(16);
    // A mapping starting with whitespace may be treated entirely as a space.
    let end = i + step;
    while (end < units.length && /^\s/u.test(units[end]!)) end++;
    const value = units.slice(i, end).join("");
    i = end;
    // ToUnicode uses UTF-16BE without the byte order mark.
    mappings.push("<" + code + "> <" + PDFHexString.fromText(value).asString().slice(4) + ">");
    codes += code;
  }
  const context = page.doc.context;
  const cmap = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /TermOrganize-UCS def /CMapType 2 def",
    "1 begincodespacerange <00> <FF> endcodespacerange",
    mappings.length + " beginbfchar", ...mappings, "endbfchar",
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  // Distinct faces prevent readers from merging neighboring directional runs.
  const font = context.obj({
    Type: "Font", Subtype: "Type1", BaseFont: levels.paragraphs[0]?.level ? "Courier-Bold" : "Courier", Encoding: "WinAnsiEncoding",
    ToUnicode: context.register(context.flateStream(cmap)),
  });
  const name = page.node.newFontDictionary("Text", context.register(font));
  // Courier's fixed advance is 0.6 em. Match the width of the painted field.
  page.pushOperators(
    pushGraphicsState(), beginText(), setFontAndSize(name, SIZE),
    setTextRenderingMode(TextRenderingMode.Invisible),
    setCharacterSqueeze(100 * width / (mappings.length * SIZE * 0.6)),
    moveText(x, y), showText(PDFHexString.of(codes)), endText(), popGraphicsState(),
  );
}

export async function drawUnicodeField(page: PDFPage, text: string, x: number, y: number, maxWidth: number, header: boolean) {
  // Leave room for accents, descenders and italic overhang on both sides.
  const width = Math.ceil(maxWidth) + 8;
  const height = 28;
  const { canvas, ctx } = await makeCanvas(width * SCALE, height * SCALE);
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.scale(SCALE, SCALE);
  ctx.font = (header ? "italic bold " : "") + SIZE +
    'px Arial, "Liberation Sans", "Noto Sans", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans CJK JP", "Noto Color Emoji", sans-serif';
  ctx.textAlign = "left";
  ctx.direction = "ltr";
  const measured = ctx.measureText(text).width;
  ctx.fillText(text, 4, 19, maxWidth);
  const image = await page.doc.embedPng(canvas.toDataURL("image/png"));
  page.drawImage(image, { x: x - 4, y: y - 9, width, height });
  // Keep different writing directions in separate PDF text runs so a reader
  // cannot infer the wrong paragraph direction from the majority script.
  const { levels } = bidi.getEmbeddingLevels(text, "ltr");
  const scale = Math.min(1, maxWidth / measured);
  let start = 0;
  for (const boundary of text.matchAll(/\s+|$/gu)) {
    const i = boundary.index + boundary[0].length;
    if (i < text.length && levels[i]! % 2 === levels[start]! % 2) continue;
    const run = text.slice(start, i);
    // Leave a physical gap for the space between runs. External extractors
    // otherwise join the surrounding words when the writing direction changes.
    const word = run.trimEnd();
    if (word) selectableText(page, word, x, y, Math.max(1, ctx.measureText(word).width * scale));
    x += ctx.measureText(run).width * scale;
    start = i;
  }
}
