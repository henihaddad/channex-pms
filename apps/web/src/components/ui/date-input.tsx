import type { ReactNode } from "react";
import { cn } from "./cn";
import { controlClasses, controlHeight } from "./controls";

/**
 * A date field that submits an ISO date (YYYY-MM-DD) under `name`. The native
 * control: every browser ships a picker, it needs no JavaScript, it reads the
 * user's locale, and a server component can render it. Values are strings.
 */
export function DateInput({
  name,
  label,
  defaultValue,
  min,
  max,
  required,
  disabled,
  className,
  testId,
  description,
  error,
  "aria-label": ariaLabel,
}: {
  name: string;
  label?: string;
  defaultValue?: string | null;
  min?: string | null;
  max?: string | null;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  testId?: string;
  /** A hint and a problem under the field, as every other field has them. */
  description?: ReactNode;
  error?: ReactNode;
  "aria-label"?: string;
}) {
  const id = `date-${name}`;
  const input = (
    <input
      id={id}
      type="date"
      name={name}
      defaultValue={defaultValue?.slice(0, 10) ?? undefined}
      min={min?.slice(0, 10) ?? undefined}
      max={max?.slice(0, 10) ?? undefined}
      required={required}
      disabled={disabled}
      aria-label={label ? undefined : (ariaLabel ?? name)}
      data-testid={testId ?? id}
      aria-invalid={error ? true : undefined}
      aria-describedby={
        [description && `${id}-hint`, error && `${id}-err`].filter(Boolean).join(" ") || undefined
      }
      className={cn(controlClasses, controlHeight.md, "tabular-nums", !label && className)}
    />
  );
  if (!label) return input;
  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)}>
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        {label}
        {input}
      </label>
      {description ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {description}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-err`} aria-live="polite" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
