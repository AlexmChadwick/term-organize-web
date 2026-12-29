"use client";

import { useEffect, useState } from "react";

export function RequestNotice({
  message,
  retry,
  label,
  pending = false,
}: {
  message: string;
  retry: () => void;
  label: string;
  pending?: boolean;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), 4000);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [pending, message]);

  return (
    <div className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
      <p className="min-w-0 flex-1 basis-60" role={pending ? "status" : "alert"} aria-atomic="true">
        {message}{pending && slow ? " This is taking longer than usual. You can wait or retry." : null}
      </p>
      {!pending || slow ? (
        <button className="btn" type="button" onClick={retry}>{label}</button>
      ) : null}
    </div>
  );
}
