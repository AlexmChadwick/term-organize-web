"use client";

import { arrowKeyCredits, clampChosenCredits, creditsCaption, endpointCreditOptions } from "@/lib/variable-credits";

/** Offer both endpoints, and a saved value between them, when the range has no whole-number credit choice. */
export function CreditStepper({
  courseLabel,
  describedBy,
  credits,
  low,
  high,
  onChange,
}: {
  courseLabel?: string;
  describedBy?: string;
  credits: number;
  low: number;
  high: number;
  onChange: (credits: number) => void;
}) {
  const caption = creditsCaption(credits, low, high);
  const label = courseLabel ? `${caption} for ${courseLabel}` : caption;
  const min = Math.ceil(low);
  const max = Math.floor(high);
  // A matching schedule section can supply a fractional value to the degree row.
  const whole = Number.isInteger(credits);
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted">
      <span>{caption}</span>
      {min > max ? (
        <select
          className="select w-24"
          value={credits}
          aria-label={label}
          aria-describedby={describedBy}
          onChange={(event) => onChange(Number(event.target.value))}
        >
          {endpointCreditOptions(credits, low, high).map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
      ) : (
        <input
          className="field w-20 py-1"
          type="number"
          inputMode="numeric"
          min={whole ? min : low}
          max={whole ? max : high}
          step={whole ? 1 : "any"}
          value={credits}
          aria-label={label}
          aria-describedby={describedBy}
          onChange={(event) => onChange(clampChosenCredits(Number(event.target.value), low, high))}
          onKeyDown={(event) => {
            if (whole || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
            event.preventDefault();
            const next = arrowKeyCredits(credits, event.key, low, high);
            if (next != null) onChange(next);
          }}
        />
      )}
    </label>
  );
}
