import type React from "react";
import { cn, Description, FieldError, Input } from "@/components/ui";
import type { DateParts } from "@/components/check-in-form";

/** The parts of the check-in form: plain inputs that work before the page's script has loaded. */

export const fieldId = (name: string): string => `f-${name}`;
const labelClass = "text-sm font-semibold text-foreground";
const describedBy = (name: string, hint: unknown, error: unknown): string | undefined =>
  [hint ? `${fieldId(name)}-hint` : null, error ? `${fieldId(name)}-err` : null]
    .filter(Boolean)
    .join(" ") || undefined;

interface Common {
  name: string;
  label: string;
  hint?: React.ReactNode;
  error?: string | null;
  className?: string;
}

const Notes = ({ name, hint, error }: Pick<Common, "name" | "hint" | "error">) => (
  <>
    {hint ? <Description id={`${fieldId(name)}-hint`}>{hint}</Description> : null}
    {error ? <FieldError id={`${fieldId(name)}-err`}>{error}</FieldError> : null}
  </>
);

/** One line of text. */
export function TextLine({
  name,
  label,
  hint,
  error,
  className,
  ...input
}: Common & React.ComponentProps<"input">) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={fieldId(name)} className={labelClass}>
        {label}
      </label>
      <Input
        id={fieldId(name)}
        name={name}
        dir="auto"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(name, hint, error)}
        className="h-11 text-base sm:text-sm"
        {...input}
      />
      <Notes name={name} hint={hint} error={error} />
    </div>
  );
}

const selectClass =
  "block h-11 w-full min-w-0 rounded-control border border-border-control bg-surface px-3 text-base text-foreground focus:border-accent aria-invalid:border-danger sm:text-sm";

/** A native list: typing jumps to an entry, and a phone shows its own picker. */
export function Pick({
  name,
  label,
  hint,
  error,
  className,
  empty,
  defaultValue,
  children,
  autoComplete,
}: Common & {
  empty: string;
  defaultValue: string | null;
  children: React.ReactNode;
  autoComplete?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={fieldId(name)} className={labelClass}>
        {label}
      </label>
      <select
        id={fieldId(name)}
        name={name}
        defaultValue={defaultValue ?? ""}
        autoComplete={autoComplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(name, hint, error)}
        className={selectClass}
      >
        <option value="">{empty}</option>
        {children}
      </select>
      <Notes name={name} hint={hint} error={error} />
    </div>
  );
}

const chip =
  "relative flex min-h-11 cursor-pointer items-center rounded-control border border-border-control px-3.5 py-1.5 text-sm hover:bg-surface-secondary has-checked:border-accent has-checked:bg-selected has-checked:font-semibold has-checked:ring-1 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent";

/** A few answers of which one is right. */
export function Choice({
  name,
  label,
  hint,
  error,
  className,
  value,
  options,
}: Common & { value: string | null; options: ReadonlyArray<{ value: string; label: string }> }) {
  return (
    <fieldset
      id={fieldId(name)}
      tabIndex={-1}
      aria-describedby={describedBy(name, hint, error)}
      className={cn("flex min-w-0 flex-col gap-1.5 outline-none", className)}
    >
      <legend className={cn(labelClass, "mb-1.5")}>{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label key={o.value} className={cn(chip, error && "border-danger")}>
            <input
              type="radio"
              name={name}
              value={o.value}
              defaultChecked={value === o.value}
              className="absolute size-px opacity-0"
            />
            {o.label}
          </label>
        ))}
      </div>
      <Notes name={name} hint={hint} error={error} />
    </fieldset>
  );
}

/**
 * A date of birth in three boxes, the month by its name: no wheel to turn back forty years, and
 * nobody has to know whether the day or the month comes first here.
 */
export function BirthDate({
  label,
  hint,
  error,
  parts,
  months,
  words,
  autoComplete,
}: Omit<Common, "name" | "className"> & {
  parts: DateParts;
  months: readonly string[];
  words: { day: string; month: string; year: string };
  autoComplete: boolean;
}) {
  const name = "birthDate";
  const small = "text-xs text-muted";
  return (
    <fieldset
      id={fieldId(name)}
      tabIndex={-1}
      aria-describedby={describedBy(name, hint, error)}
      className="flex min-w-0 flex-col gap-1.5 outline-none"
    >
      <legend className={cn(labelClass, "mb-1.5")}>{label}</legend>
      <div className="grid grid-cols-[4.5rem_minmax(0,1fr)_5.5rem] gap-2">
        <label className="flex flex-col gap-1">
          <span className={small}>{words.day}</span>
          <Input
            name="birthDay"
            inputMode="numeric"
            maxLength={2}
            defaultValue={parts.day}
            autoComplete={autoComplete ? "bday-day" : "off"}
            aria-invalid={error ? true : undefined}
            className="h-11 text-base tabular-nums sm:text-sm"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={small}>{words.month}</span>
          <select
            name="birthMonth"
            defaultValue={parts.month}
            autoComplete={autoComplete ? "bday-month" : "off"}
            aria-invalid={error ? true : undefined}
            className={selectClass}
          >
            <option value="" />
            {months.map((m, i) => (
              <option key={m} value={String(i + 1).padStart(2, "0")}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={small}>{words.year}</span>
          <Input
            name="birthYear"
            inputMode="numeric"
            maxLength={4}
            defaultValue={parts.year}
            autoComplete={autoComplete ? "bday-year" : "off"}
            aria-invalid={error ? true : undefined}
            className="h-11 text-base tabular-nums sm:text-sm"
          />
        </label>
      </div>
      <Notes name={name} hint={hint} error={error} />
    </fieldset>
  );
}
