import type { ReactNode } from "react";
import { cn } from "./cn";
import { controlClasses, controlHeight } from "./controls";

/**
 * A figure typed next to its unit, inside one box: "€ 60", "10 %", "3 nights". The text stays
 * what was typed; whoever uses it reads it (`parseAmount`, `percentToBps`).
 */
export function Figure({
  id,
  label,
  value,
  onChange,
  before,
  after,
  bad,
  disabled,
  describedBy,
  placeholder,
  className,
  testId,
}: {
  id?: string;
  /** Read out, not shown: the row the figure stands in says what it is. */
  label: string;
  value: string;
  onChange: (text: string) => void;
  before?: ReactNode;
  after?: ReactNode;
  bad?: boolean;
  disabled?: boolean;
  describedBy?: string | undefined;
  placeholder?: string;
  className?: string;
  testId?: string;
}) {
  return (
    <span
      className={cn(
        controlClasses,
        controlHeight.md,
        "inline-flex w-auto items-center gap-1.5 px-0 has-focus-visible:border-accent has-focus-visible:outline-2 has-focus-visible:-outline-offset-1 has-focus-visible:outline-accent",
        bad && "border-danger",
        disabled && "opacity-60",
        className,
      )}
    >
      {before ? <span className="shrink-0 ps-3 text-muted">{before}</span> : null}
      <input
        id={id}
        aria-label={label}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-invalid={bad ? true : undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
        className={cn(
          "h-full w-14 min-w-0 flex-1 bg-transparent tabular-nums outline-none placeholder:text-muted/80",
          before ? "ps-0" : "ps-3",
          after ? "pe-0" : "pe-3",
        )}
      />
      {after ? <span className="shrink-0 pe-3 text-muted">{after}</span> : null}
    </span>
  );
}
