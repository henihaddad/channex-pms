"use client";

import { useId, type ReactNode } from "react";
import { cn } from "./cn";

/** One of a few ways to go, each said in a line of its own; none is chosen while `value` is null. */
export function Choices<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
  testId,
}: {
  label: ReactNode;
  value: T | null;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: ReactNode; hint?: ReactNode }>;
  className?: string;
  testId?: string;
}) {
  const group = useId();
  return (
    <fieldset className={cn("min-w-0", className)} data-testid={testId}>
      <legend className="text-sm font-bold">{label}</legend>
      <div className="mt-2.5 grid gap-1.5">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 has-focus-visible:outline-2 has-focus-visible:outline-accent has-disabled:cursor-not-allowed has-disabled:opacity-60",
              value === o.value
                ? "border-accent bg-selected"
                : "border-border hover:border-border-control",
            )}
          >
            <input
              type="radio"
              name={group}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="size-4 shrink-0 accent-accent"
            />
            <span className="min-w-0 text-sm">
              <span className="font-semibold">{o.label}</span>
              {o.hint ? <span className="block text-xs text-muted">{o.hint}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
