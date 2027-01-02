/** Stays mounted while empty. Each attempt inserts a new message so a repeat can be announced. */
export function RejectedEntryStatus({ id, attempt, message = "This entry was not saved because it looks personal. Edit it and try again.", className = "" }: {
  id: string;
  attempt: number;
  message?: string;
  className?: string;
}) {
  return (
    <span id={id} role="status" className={`text-sm text-warn empty:sr-only ${className}`}>
      {attempt ? <span key={attempt}>{message}</span> : null}
    </span>
  );
}
