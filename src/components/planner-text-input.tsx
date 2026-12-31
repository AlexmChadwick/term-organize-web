"use client";

import { TextInput } from "@/components/ui";
import { useId, useState } from "react";

/** A rejected draft belongs only to its editor. Other actions use the filtered plan. */
export function PlannerTextInput({ label, hideLabel, className, placeholder, value, onSave }: {
  label: string;
  hideLabel?: boolean;
  className?: string;
  placeholder?: string;
  value: string;
  onSave: (text: string) => string[];
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const warning = removed.length
    ? `We removed text that looked personal from the saved plan (${removed.join(", ")}). Edit this field to save a replacement.`
    : "";

  return (
    <div className={hideLabel ? "grid min-w-0 gap-1" : "label"}>
      <label className={hideLabel ? "sr-only" : undefined} htmlFor={id}>{label}</label>
      <TextInput
        id={id}
        className={className}
        placeholder={placeholder}
        autoComplete="off"
        aria-describedby={warning ? `${id}-warning` : undefined}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft === null) return;
          const fields = onSave(draft);
          setRemoved(fields);
          if (!fields.length) setDraft(null);
        }}
      />
      {draft !== null && (
        <span id={`${id}-warning`} role="status" className="text-sm text-warn empty:sr-only">{warning}</span>
      )}
    </div>
  );
}
