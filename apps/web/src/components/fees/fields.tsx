import type { ReactNode } from "react";
import { cn, FieldError } from "@/components/ui";

/** The columns every row of the panel lines up on: what it is about, then its figures. */
export const ROW =
  "grid items-center gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0 first:pt-0";

/** What a row is about on the start side, its figures beside it, and what is wrong under both. */
export function Row({
  label,
  hint,
  error,
  errorId,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  errorId?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn(ROW, "sm:grid-cols-[9.5rem_minmax(0,1fr)]")}>
      <span className="text-sm">
        <span className="font-medium">{label}</span>
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
      <span className="flex flex-wrap items-center gap-2 text-sm">{children}</span>
      {error && errorId ? (
        <FieldError id={errorId} className="sm:col-start-2">
          {error}
        </FieldError>
      ) : null}
    </div>
  );
}
