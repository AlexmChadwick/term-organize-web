"use client";

import { useEffect, useState } from "react";

export function RequestNotice({
  message,
  retry,
  label,
  statusLabel,
  pending = false,
  background = false,
}: {
  message: string;
  retry: () => void;
  label: string;
  statusLabel?: string;
  pending?: boolean;
  background?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), 4000);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [pending, message, attempt]);

  // Keep the focused retry button in place until the request resolves.
  const waiting = pending && !slow;
  if (waiting && background && !attempt) return null;

  return (
    <div className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
      <p className="min-w-0 flex-1 basis-60" role={pending ? "status" : "alert"} aria-label={statusLabel} aria-atomic="true">
        {message}{pending && slow ? " This is taking longer than usual. You can wait or retry." : null}
      </p>
      {!waiting || attempt > 0 ? (
        <button
          className="btn"
          type="button"
          aria-disabled={waiting}
          onClick={() => {
            if (waiting) return;
            setSlow(false);
            setAttempt((value) => value + 1);
            retry();
          }}
        >
          {label}
        </button>
      ) : null}
    </div>
  );
}
