"use client";

import { RequestNotice } from "@/components/request-notice";

export default function Error({ reset }: { reset: () => void }) {
  return (
    <div className="grid gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">This page hit a problem</h1>
      <RequestNotice message="We couldn't show this page. Check your connection and try again." label="Retry page" retry={reset} />
    </div>
  );
}
