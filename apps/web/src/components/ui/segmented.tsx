"use client";

import { useId, type ReactNode } from "react";
import { cn } from "./cn";

/**
 * One choice of a few, all in view (a native radio group, so arrows, forms and screen readers
 * work as they always do). Use it for two to four short options; more belong in a select.
 */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  name,
  size = "md",
  className,
  testId,
}: {
  /** Says what is being chosen; read out, not shown. */
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: ReactNode; disabled?: boolean }>;
  name?: string;
  size?: "sm" | "md";
  className?: string;
  testId?: string;
}) {
  const auto = useId();
  const group = name ?? auto;
  return (
    <fieldset
      className={cn("inline-flex max-w-full rounded-full bg-default p-0.75", className)}
      data-testid={testId}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <label
          key={o.value}
          className={cn(
            "relative flex min-w-0 flex-auto cursor-pointer items-center justify-center rounded-full font-semibold whitespace-nowrap transition-colors select-none has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent",
            size === "sm"
              ? "h-6.5 px-2.5 text-xs pointer-coarse:min-h-10"
              : "h-8.5 px-3.5 text-sm pointer-coarse:min-h-11",
            o.value === value
              ? "bg-surface text-foreground shadow-surface"
              : "text-muted hover:text-foreground",
            o.disabled && "pointer-events-none opacity-50",
          )}
        >
          <input
            type="radio"
            name={group}
            value={o.value}
            checked={o.value === value}
            disabled={o.disabled}
            onChange={() => onChange(o.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
          <span className="truncate">{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
