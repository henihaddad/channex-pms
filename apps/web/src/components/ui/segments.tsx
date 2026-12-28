import type { ReactNode } from "react";
import { cn } from "./cn";

/**
 * One choice out of a few, side by side: radio buttons drawn as one control, so the arrow keys,
 * the form and a screen reader treat it as what it is. Give `value` and `onChange` in a client
 * component, `defaultValue` in a plain form.
 */
export function Segments<V extends string>({
  name,
  label,
  options,
  value,
  defaultValue,
  onChange,
  disabled,
  wrap = false,
  className,
  testId,
}: {
  name: string;
  /** Names the group for a screen reader; a visible heading usually says it already. */
  label: string;
  options: ReadonlyArray<{ value: V; label: ReactNode }>;
  value?: V;
  defaultValue?: V;
  onChange?: (value: V) => void;
  disabled?: boolean;
  /** Let the options take several rows as separate pills, for more than three long ones. */
  wrap?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <fieldset
      disabled={disabled}
      data-testid={testId}
      className={cn(
        "max-w-full min-w-0 text-[13px]",
        wrap
          ? "flex flex-wrap gap-1.5"
          : "inline-flex w-fit overflow-hidden rounded-full border border-border-control bg-surface",
        className,
      )}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <label
          key={o.value}
          className={cn(
            "flex cursor-pointer items-center text-center leading-tight font-semibold text-muted transition-colors sm:whitespace-nowrap hover:text-foreground has-checked:bg-foreground has-checked:text-background has-disabled:cursor-default has-disabled:opacity-60",
            // the ring sits inside the pill, which clips anything outside it
            "has-focus-visible:outline-2 has-focus-visible:-outline-offset-4 has-focus-visible:outline-accent has-checked:has-focus-visible:outline-background",
            "py-1.75 pointer-coarse:min-h-11",
            wrap ? "rounded-full border border-border-control bg-surface px-3" : "px-3.5",
          )}
        >
          <input
            type="radio"
            name={name}
            value={o.value}
            className="sr-only"
            {...(value === undefined
              ? { defaultChecked: o.value === defaultValue }
              : { checked: o.value === value })}
            {...(onChange ? { onChange: () => onChange(o.value) } : {})}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}
