/**
 * Degree-plan PDF in the audit's View Plan layout.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Follows Logic/DegreePlan/DegreePlanPDF.swift on A4 with 18 pt line spacing,
 * baselines from 54 to 774 and dash bullets 30 pt left of section and course
 * lines. Helvetica starts at 12 pt. Long lines shrink to fit. Other scripts
 * use local fonts rendered as images with a selectable Unicode text layer.
 */

import { PDFDocument, StandardFonts } from "pdf-lib";
import type { DegreePlan } from "./requirements";
import { bodyLines, headerLines } from "./degree-format";

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const LINE = 18;
const FIRST_BASELINE = 54;
const LAST_BASELINE = 774;
const INDENT_X = [36, 96, 126];

export async function renderDegreePlanPDF(plan: DegreePlan, printedAt = new Date(), includeStudent = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Degree Audit Plan - ${plan.name}`);
  doc.setCreator("Term Organize");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const header = await doc.embedFont(StandardFonts.HelveticaBoldOblique);
  const supported = new Set(regular.getCharacterSet());
  const canDraw = (text: string) => [...text].every((ch) => supported.has(ch.codePointAt(0)!));
  const blank = { indent: 0, text: " ", header: false };
  const lines = [
    blank,
    blank,
    ...headerLines(plan, printedAt, includeStudent).map((text) => ({ indent: 0, text, header: true })),
    ...bodyLines(plan).map((line) => ({ indent: line.indent, text: line.text, header: false })),
    blank,
    blank,
  ];
  const lastVisible = lines.findLastIndex((line) => line.text !== " ");
  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let baseline = FIRST_BASELINE;
  for (const [index, line] of lines.entries()) {
    if (baseline > LAST_BASELINE) {
      if (index > lastVisible) break;
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      baseline = FIRST_BASELINE;
    }
    const shown = line.text.replace(/[\r\n\t]/g, " ");
    const font = line.header ? header : regular;
    const x = INDENT_X[line.indent] ?? 36;
    const y = PAGE_HEIGHT - baseline;
    if (shown.trim()) {
      const maxWidth = PAGE_WIDTH - x - 36;
      if (canDraw(shown)) {
        const size = Math.min(12, maxWidth / font.widthOfTextAtSize(shown, 1));
        page.drawText(shown, { x, y, size, font });
      } else {
        // Preserve the standard heading or course code as native Helvetica.
        const prefix = shown.match(line.header ? /^.*?: +/ : /^.*? Hours?\) +/)?.[0] ?? "";
        const label = canDraw(prefix) ? prefix : "";
        const offset = font.widthOfTextAtSize(label, 12);
        const { drawUnicodeField } = await import("./pdf-unicode");
        if (label && offset < maxWidth - 12) {
          page.drawText(label, { x, y, size: 12, font });
          await drawUnicodeField(page, shown.slice(label.length), x + offset, y, maxWidth - offset, line.header);
        } else {
          await drawUnicodeField(page, shown, x, y, maxWidth, line.header);
        }
      }
    }
    if (line.indent > 0) {
      page.drawText("-", { x: x - 30, y, size: 12, font: regular });
    }
    baseline += LINE;
  }
  return doc.save();
}

export function downloadBytes(filename: string, bytes: Uint8Array, type: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
