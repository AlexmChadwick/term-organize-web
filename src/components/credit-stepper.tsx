"use client";

import { clampChosenCredits, creditChoices, creditsCaption } from "@/lib/variable-credits";

/** A whole-number stepper, or a choice of endpoints when no whole number fits. */
export function CreditStepper({
  courseLabel,
  describedBy,
  credits,
  creditsFromImport,
  low,
  high,
  onChange,
}: {
  courseLabel?: string;
  describedBy?: string;
  credits: number;
  creditsFromImport?: boolean;
  low: number;
  high: number;
  onChange: (credits: number) => void;
}) {
  const caption = creditsCaption(credits, low, high, creditsFromImport);
  const choices = creditChoices(low, high);
  const value = creditsFromImport ? credits : clampChosenCredits(credits, low, high);
  const label = courseLabel ? `${caption} for ${courseLabel}` : caption;
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted">
      <span>{caption}</span>
      {choices.step === 1 ? (
        <input
          className="field w-20 py-1"
          type="number"
          inputMode="numeric"
          {...choices}
          value={value}
          aria-label={label}
          aria-describedby={describedBy}
          onChange={(event) => onChange(clampChosenCredits(Number(event.target.value), low, high))}
        />
      ) : (
        <select className="select w-24 py-1" value={value} aria-label={label} aria-describedby={describedBy} onChange={(event) => onChange(Number(event.target.value))}>
          {value !== choices.min && value !== choices.max ? <option disabled value={value}>{value}</option> : null}
          <option value={choices.min}>{choices.min}</option>
          <option value={choices.max}>{choices.max}</option>
        </select>
      )}
    </label>
  );
}
