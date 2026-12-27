"use client";

import type { ReactNode } from "react";
import { cn } from "./cn";

/** On or off, taking effect as soon as it is pressed: a checkbox with the role of a switch. */
export function Switch({
  checked,
  onChange,
  children,
  description,
  disabled,
  className,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center justify-between gap-4 py-1.5 text-sm text-foreground pointer-coarse:min-h-11",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <span className="min-w-0">
        {children}
        {description ? <span className="block text-xs text-muted">{description}</span> : null}
      </span>
      <span className="relative inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          data-testid={testId}
          className="peer absolute inset-0 z-10 cursor-pointer opacity-0"
        />
        <span
          aria-hidden="true"
          className="h-5.5 w-9.5 rounded-full border border-border-control bg-default transition-colors peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
        />
        <span
          aria-hidden="true"
          className="absolute start-0.75 top-0.75 size-4 rounded-full bg-border-control transition-all peer-checked:start-4.75 peer-checked:bg-surface"
        />
      </span>
    </label>
  );
}
