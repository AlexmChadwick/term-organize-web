"use client";

import { TextInput } from "@/components/ui";
import { privateText } from "@/lib/privacy";
import { useId, useState } from "react";

/** A rejected draft belongs only to its editor. Other actions use the filtered plan. */
export function PlannerTextInput({ label, hideLabel, inRow, className, placeholder, suggestions, value, onSave }: {
  label: string;
  hideLabel?: boolean;
  /** Join a wrapping flex row and put the warning on its own line below the other controls. */
  inRow?: boolean;
  className?: string;
  placeholder?: string;
  suggestions?: readonly string[];
  value: string;
  onSave: (text: string) => string[];
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saveError, setSaveError] = useState("");
  // The text depends only on the draft, so saving on blur cannot move the control being clicked.
  const warning = saveError
    || (draft !== null && privateText(draft)
      ? `${label} looks personal, so the saved plan leaves it out. Edit it to save a replacement.`
      : "");

  function save(text: string) {
    try {
      const fields = onSave(text);
      setSaveError("");
      setDraft(fields.length ? text : null);
    } catch {
      setDraft(text);
      setSaveError("This change was not saved.");
    }
  }

  return (
    <div className={inRow ? "contents" : hideLabel ? "grid min-w-0 gap-1" : "label"}>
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
      {/* Keep this mounted while empty so screen readers announce the text when it arrives. */}
      <span
        id={`${id}-warning`}
        role="status"
        className={`text-sm text-warn empty:sr-only${inRow ? " order-last basis-full" : ""}`}
      >
        {warning}
      </span>
    </div>
  );
}
