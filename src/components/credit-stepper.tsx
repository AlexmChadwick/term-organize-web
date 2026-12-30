"use client";

import { clampChosenCredits, creditsCaption, orderedCreditBounds } from "@/lib/variable-credits";

/** Whole-number stepper or endpoint picker for one variable-credit row. */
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
  const bounds = orderedCreditBounds(low, high);
  const min = Math.ceil(bounds.low);
  const max = Math.floor(bounds.high);
  const value = creditsFromImport ? credits : clampChosenCredits(credits, low, high);
  const caption = creditsCaption(value, low, high);
  const label = courseLabel ? `${caption} for ${courseLabel}` : caption;
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted">
      <span>{caption}</span>
      {min > max ? (
        <select
          className="select w-24 py-1"
          aria-label={label}
          aria-describedby={describedBy}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        >
          {value !== bounds.low && value !== bounds.high ? <option disabled value={value}>{value}</option> : null}
          <option value={bounds.low}>{bounds.low}</option>
          <option value={bounds.high}>{bounds.high}</option>
        </select>
      ) : (
        <input
          className="field w-20 py-1"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={value}
          aria-label={label}
          aria-describedby={describedBy}
          onChange={(event) => onChange(clampChosenCredits(Number(event.target.value), low, high))}
        />
      )}
    </label>
  );
}
