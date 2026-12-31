import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readableInk } from "@/components/bits";
import { COURSE_PALETTE } from "@/lib/models";

const css = readFileSync("src/app/globals.css", "utf8");

function rgb(hex: string) {
  return [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
}

function composite(fill: string, background: string) {
  const values = fill.slice(5, -1).split(",").map(Number);
  const alpha = values[3];
  return rgb(background).map((channel, index) => Math.round(channel * (1 - alpha) + values[index] * alpha));
}

function luminance(color: number[]) {
  const [r, g, b] = color.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(text: string, background: number[]) {
  const a = luminance(rgb(text));
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe.each([":root", ".dark"])("%s text contrast", (selector) => {
  const theme = css.split(selector + " {")[1].split("}")[0];
  const colors = Object.fromEntries([...theme.matchAll(/--([\w-]+): (#[\da-f]{6});/gi)].map(([, name, value]) => [name, value]));

  it("keeps the schedule readable over the actual translucent calendar fills", () => {
    const surface = colors["surface-2"];
    const blockedFill = theme.match(/--blocked-fill: (rgba\([^)]+\))/)![1];
    expect(contrast(colors["blocked-ink"], composite(blockedFill, surface))).toBeGreaterThanOrEqual(4.5);

    for (const color of COURSE_PALETTE) {
      const ink = readableInk(color.text, color.fill, surface);
      expect(contrast(ink, composite(color.fill, surface)), color.name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps navigation, status and body text readable on each surface", () => {
    for (const background of ["bg", "surface", "surface-2"]) {
      for (const text of ["ink", "muted", "accent", "good", "warn", "bad"]) {
        expect(contrast(colors[text], rgb(colors[background])), text + " on " + background).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(colors["accent-ink"], rgb(colors.accent))).toBeGreaterThanOrEqual(4.5);
  });
});
