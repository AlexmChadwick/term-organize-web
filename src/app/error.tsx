"use client";

export default function Error({ reset }: { reset: () => void }) {
  return (
    <div className="grid gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">This page hit a problem</h1>
      <button className="btn justify-self-start" type="button" onClick={reset}>Retry page</button>
    </div>
  );
}
