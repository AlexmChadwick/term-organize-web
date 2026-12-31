"use client";

import { TextInput } from "@/components/ui";
import { privateText } from "@/lib/privacy";
import { useId, useState } from "react";

/** A rejected draft belongs only to its editor. Other actions use the filtered plan. */
export function PlannerTextInput({ label, hideLabel, className, placeholder, suggestions, value, onSave }: {
  label: string;
  hideLabel?: boolean;
  className?: string;
  placeholder?: string;
  suggestions?: readonly string[];
  value: string;
  onSave: (text: string) => string[];
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [saveError, setSaveError] = useState("");
  const warning = saveError
    || (removed.length
      ? `We removed text that looked personal from the saved plan (${removed.join(", ")}). Edit this field to save a replacement.`
      : draft !== null && privateText(draft)
        ? "This text looks personal. Remove personal details to save it."
        : "");

  function save(text: string) {
    try {
      const fields = onSave(text);
      setSaveError("");
      setRemoved(fields);
      setDraft(fields.length ? text : null);
    } catch {
      setDraft(text);
      setSaveError("This change was not saved.");
    }
  }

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
        onChange={(event) => {
          setDraft(event.target.value);
          setSaveError("");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (draft !== null) save(draft);
        }}
        onBlur={() => {
          if (draft !== null) save(draft);
        }}
      />
      {suggestions && (
        <div className="flex flex-wrap gap-1">
          {suggestions.map((idea) => (
            <button key={idea} className="chip" type="button" onClick={() => save(idea)}>
              {idea}
            </button>
          ))}
        </div>
      )}
      <span
        id={`${id}-warning`}
        role={warning ? "status" : undefined}
        className="min-h-10 text-sm text-warn"
      >
        {warning}
      </span>
    </div>
  );
}
