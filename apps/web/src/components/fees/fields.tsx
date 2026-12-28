import type { HTMLAttributes, ReactNode } from "react";
import { cn, FieldError } from "@/components/ui";

/** The columns every row of the panel lines up on: what it is about, then its figures. */
export const ROW =
  "grid items-center gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0 first:pt-0";

/**
 * What a row is about on the start side, its figures beside it, and what is wrong under both. The
 * name stays beside the first figure however much there is to say below it.
 */
export function Row({
  label,
  hint,
  error,
  errorId,
  wide = false,
  children,
  ...rest
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  errorId?: string;
  /** More room for what the row is about, where the choices beside it are short. */
  wide?: boolean;
  children: ReactNode;
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={cn(
        ROW,
        "sm:items-start",
        wide ? "sm:grid-cols-[13rem_minmax(0,1fr)]" : "sm:grid-cols-[9.5rem_minmax(0,1fr)]",
      )}
    >
      <span className="flex flex-col justify-center text-sm sm:min-h-10.5">
        <span className="font-medium">{label}</span>
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
      <div className="flex flex-wrap items-center gap-2 text-sm">{children}</div>
      {error && errorId ? (
        <FieldError id={errorId} className="sm:col-start-2">
          {error}
        </FieldError>
      ) : null}
    </div>
  );
}
