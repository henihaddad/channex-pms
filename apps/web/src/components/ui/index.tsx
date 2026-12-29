import type { ComponentProps, ReactNode } from "react";
import { Children, isValidElement, useId } from "react";
import NextLink from "@/components/link";
import { cn } from "./cn";
import { buttonClasses, type ButtonSize, type ButtonVariant } from "./button";
import { controlClasses, controlHeight } from "./controls";
import { DateInput as DateInputField } from "./date-input";

/**
 * The OTAbridge kit (ADR-0011). Every component is ours: native elements,
 * Tailwind classes, the tokens in globals.css. Pages import from here and
 * never from a component library, so the look is decided in one place and a
 * server component can render every piece. Props are strings, booleans and
 * elements; the few interactive pieces (tabs, dialogs, the palette) live in
 * their own client files and are re-exported at the bottom.
 */

export { cn };
export { buttonClasses };
export { DateInput } from "./date-input";

// ---------------------------------------------------------------- buttons

export function Button({
  variant = "primary",
  size = "md",
  disabled,
  fullWidth,
  className,
  type = "button",
  children,
  ...rest
}: Omit<ComponentProps<"button">, "children"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      className={buttonClasses(variant, size, className, fullWidth)}
      {...rest}
    >
      {children}
    </button>
  );
}

/** A link that looks like a button (client-side navigation, no JavaScript of its own). */
export function LinkButton({
  variant = "secondary",
  size = "md",
  fullWidth,
  className,
  ...rest
}: ComponentProps<typeof NextLink> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}) {
  return <NextLink className={buttonClasses(variant, size, className, fullWidth)} {...rest} />;
}

/** One of the pills above a list, each a link to the list it names: the one that is open is dark. */
export const pillClass = (active: boolean): string =>
  cn(
    "inline-flex h-8.5 items-center rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors",
    active
      ? "bg-foreground text-background"
      : "border border-border bg-surface text-muted hover:text-foreground",
  );

/** A plain anchor that looks like a button, for downloads and API links. */
export function AnchorButton({
  variant = "secondary",
  size = "md",
  fullWidth,
  className,
  ...rest
}: ComponentProps<"a"> & { variant?: ButtonVariant; size?: ButtonSize; fullWidth?: boolean }) {
  return <a className={buttonClasses(variant, size, className, fullWidth)} {...rest} />;
}

// ---------------------------------------------------------------- fields

export function Input({
  className,
  variant,
  ...props
}: ComponentProps<"input"> & { variant?: "primary" | "secondary" }) {
  return (
    <input
      className={cn(
        controlClasses,
        controlHeight.md,
        variant === "secondary" && "bg-surface-secondary",
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, rows = 4, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      rows={rows}
      className={cn(controlClasses, "resize-y py-2.5 leading-relaxed", className)}
      {...props}
    />
  );
}

export function Label({
  children,
  htmlFor,
  className,
}: {
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <label htmlFor={htmlFor} className={cn("text-sm font-semibold text-foreground", className)}>
      {children}
    </label>
  );
}

export function Description({
  children,
  className,
  id,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <p id={id} className={cn("text-xs text-muted", className)}>
      {children}
    </p>
  );
}

/**
 * The error under a field. A polite live region, not an alert: a server render that shows it
 * again must not interrupt a screen reader each time (WCAG 4.1.3).
 */
export function FieldError({
  children,
  className,
  id,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <p id={id} aria-live="polite" className={cn("text-xs font-medium text-danger", className)}>
      {children}
    </p>
  );
}

/** The ids a control's `aria-describedby` points at: its hint and its error, when shown. */
function describedBy(id: string, hint: unknown, error: unknown): string | undefined {
  return (
    [hint ? `${id}-hint` : null, error ? `${id}-err` : null].filter(Boolean).join(" ") || undefined
  );
}

export function Separator({ className }: { className?: string }) {
  return <hr className={cn("border-0 border-t border-border", className)} />;
}

/** Label + input + optional hint and error, the one way a form field is built. */
export function Field({
  label,
  name,
  type = "text",
  required = true,
  autoComplete,
  placeholder,
  defaultValue,
  value,
  onChange,
  description,
  error,
  className,
  min,
  max,
  step,
  disabled,
  readOnly,
  testId,
  inputMode,
  pattern,
  spellCheck,
  maxLength,
  minLength,
  id: givenId,
  dir,
}: {
  label: string;
  name: string;
  /** Overrides the default `field-{name}` when two forms on a page share a field name. */
  id?: string;
  inputMode?: ComponentProps<"input">["inputMode"];
  pattern?: string;
  spellCheck?: boolean;
  maxLength?: number;
  minLength?: number;
  type?: string;
  required?: boolean;
  autoComplete?: string;
  placeholder?: string;
  defaultValue?: string | number | null;
  /** Controlled, together with `onChange`, which receives the value; not for a date. */
  value?: string;
  onChange?: (value: string) => void;
  description?: ReactNode;
  error?: ReactNode;
  className?: string;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  disabled?: boolean;
  readOnly?: boolean;
  /** For a value that reads one way in every language, such as coordinates. */
  dir?: "ltr" | "auto";
  testId?: string;
}) {
  if (type === "date")
    return (
      <DateInputField
        label={label}
        name={name}
        defaultValue={defaultValue == null ? null : String(defaultValue)}
        min={min == null ? null : String(min)}
        max={max == null ? null : String(max)}
        required={required}
        disabled={disabled}
        className={className}
        testId={testId}
      />
    );
  const id = givenId ?? `field-${name}`;
  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        type={type}
        required={required}
        disabled={disabled}
        readOnly={readOnly}
        inputMode={inputMode}
        pattern={pattern}
        spellCheck={spellCheck}
        maxLength={maxLength}
        minLength={minLength}
        dir={dir}
        // what is typed reads left to right; the field still starts where the others do
        className={dir === "ltr" ? "rtl:text-right" : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, description, error)}
        {...(value === undefined
          ? { defaultValue: defaultValue == null ? undefined : String(defaultValue) }
          : { value, onChange: (e) => onChange?.(e.target.value) })}
        placeholder={placeholder}
        autoComplete={autoComplete}
        min={min}
        max={max}
        step={step}
        data-testid={testId}
      />
      {description ? <Description id={`${id}-hint`}>{description}</Description> : null}
      {error ? <FieldError id={`${id}-err`}>{error}</FieldError> : null}
    </div>
  );
}

/** Label + textarea. */
export function TextareaField({
  label,
  name,
  required = false,
  placeholder,
  defaultValue,
  description,
  rows = 4,
  className,
  error,
  id: givenId,
  maxLength,
}: {
  label: string;
  name: string;
  required?: boolean;
  placeholder?: string;
  defaultValue?: string | null;
  description?: ReactNode;
  rows?: number;
  className?: string;
  error?: ReactNode;
  id?: string;
  maxLength?: number;
}) {
  const id = givenId ?? `field-${name}`;
  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        name={name}
        required={required}
        defaultValue={defaultValue ?? undefined}
        placeholder={placeholder}
        rows={rows}
        maxLength={maxLength}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, description, error)}
      />
      {description ? <Description id={`${id}-hint`}>{description}</Description> : null}
      {error ? <FieldError id={`${id}-err`}>{error}</FieldError> : null}
    </div>
  );
}

type OptionLike = { value: string; label: ReactNode; disabled?: boolean; group?: string };

function optionsFromChildren(children: ReactNode, group?: string): OptionLike[] {
  const out: OptionLike[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const p = child.props as {
      value?: string | number;
      children?: ReactNode;
      disabled?: boolean;
      label?: string;
    };
    if (child.type === "optgroup") {
      out.push(...optionsFromChildren(p.children, p.label));
      return;
    }
    const label = p.children ?? p.label ?? p.value ?? "";
    const value = p.value === undefined ? String(labelText(label)) : String(p.value);
    out.push({ value, label, disabled: p.disabled, ...(group ? { group } : {}) });
  });
  return out;
}

/** The options as they are listed: neighbours of one group under its name. */
function optionList(items: readonly OptionLike[]): ReactNode {
  const option = (i: OptionLike) => (
    <option key={i.value} value={i.value} disabled={i.disabled}>
      {labelText(i.label) || i.value}
    </option>
  );
  const parts: Array<{ group: string | undefined; items: OptionLike[] }> = [];
  for (const i of items) {
    const last = parts.at(-1);
    if (last && last.group === i.group) last.items.push(i);
    else parts.push({ group: i.group, items: [i] });
  }
  return parts.map((p) =>
    p.group === undefined ? (
      p.items.map(option)
    ) : (
      <optgroup key={`group-${p.group}`} label={p.group}>
        {p.items.map(option)}
      </optgroup>
    ),
  );
}

function labelText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(labelText).join("");
  if (isValidElement(node)) return labelText((node.props as { children?: ReactNode }).children);
  return "";
}

/** The arrow that says "a list", for a select inside something `relative`. */
export const chevron = (
  <svg
    aria-hidden="true"
    viewBox="0 0 16 16"
    width="14"
    height="14"
    className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted"
  >
    <path
      d="M4 6l4 4 4-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * A select that accepts the same `<option>` children as the native element and
 * renders the native element, styled. Submits `name=value` with the form; the
 * first option is selected by default unless a placeholder is given. `onChange`
 * receives the value, not the event.
 */
export function Select({
  name,
  id,
  label,
  defaultValue,
  value,
  onChange,
  placeholder,
  required,
  disabled,
  className,
  size,
  options,
  children,
  "aria-label": ariaLabel,
  "aria-busy": busy,
  testId,
  "data-testid": dataTestId,
  form,
  description,
  error,
}: {
  name?: string;
  id?: string;
  label?: ReactNode;
  /** A hint under the select, as a Field has. */
  description?: ReactNode;
  defaultValue?: string | number | null;
  value?: string | null;
  onChange?: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md";
  options?: OptionLike[];
  children?: ReactNode;
  "aria-label"?: string;
  /** What was picked is on its way: the page under it still shows the choice before. */
  "aria-busy"?: boolean;
  testId?: string;
  /** Same as `testId`, for call sites written like a native element. */
  "data-testid"?: string;
  form?: string;
  error?: ReactNode;
}) {
  const items = options ?? optionsFromChildren(children);
  const autoId = useId();
  // a visible label always names its select, even without a name or id
  const selectId = id ?? (name ? `select-${name}` : label ? autoId : undefined);
  const controlled = value !== undefined;
  const initial =
    defaultValue === undefined || defaultValue === null ? undefined : String(defaultValue);
  const select = (
    <div className={cn("relative", !label && className)}>
      <select
        id={selectId}
        name={name}
        form={form}
        required={required}
        disabled={disabled}
        aria-label={label ? undefined : (ariaLabel ?? name)}
        aria-busy={busy || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={label && selectId ? describedBy(selectId, description, error) : undefined}
        data-testid={testId ?? dataTestId}
        {...(controlled
          ? { value: value ?? "" }
          : { defaultValue: initial ?? (placeholder ? "" : undefined) })}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
        className={cn(
          controlClasses,
          size === "sm" ? controlHeight.sm : controlHeight.md,
          "appearance-none pe-9 aria-busy:cursor-progress aria-busy:text-muted",
        )}
      >
        {placeholder ? (
          <option value="" disabled={required}>
            {placeholder}
          </option>
        ) : null}
        {optionList(items)}
      </select>
      {chevron}
    </div>
  );
  if (!label) return select;
  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)}>
      <Label htmlFor={selectId}>{label}</Label>
      {select}
      {description ? (
        <Description id={selectId ? `${selectId}-hint` : undefined}>{description}</Description>
      ) : null}
      {error ? (
        <FieldError id={selectId ? `${selectId}-err` : undefined}>{error}</FieldError>
      ) : null}
    </div>
  );
}

/** Label + select. */
export function SelectField(props: ComponentProps<typeof Select> & { label: ReactNode }) {
  return <Select {...props} />;
}

export function Checkbox({
  children,
  description,
  name,
  value,
  defaultChecked,
  checked,
  onChange,
  className,
  disabled,
  testId,
}: {
  children?: ReactNode;
  /** What ticking it does, under the label. */
  description?: ReactNode;
  name?: string;
  value?: string;
  defaultChecked?: boolean;
  /** Controlled, together with `onChange`. */
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  className?: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <label
      className={cn(
        "inline-flex gap-2.5 text-sm text-foreground",
        description ? "items-start" : "items-center",
        disabled && "opacity-60",
        className,
      )}
    >
      <input
        type="checkbox"
        name={name}
        value={value}
        defaultChecked={defaultChecked}
        checked={checked}
        onChange={onChange ? (e) => onChange(e.target.checked) : undefined}
        disabled={disabled}
        data-testid={testId}
        className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
      />
      {description ? (
        <span className="min-w-0">
          {children}
          <span className="block text-xs text-muted">{description}</span>
        </span>
      ) : (
        children
      )}
    </label>
  );
}

/** Controls laid out on one row that wraps; labels above, actions at the end. */
export function FormRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-wrap items-end gap-3", className)}>{children}</div>;
}

/** A form stacked vertically with the standard gap. */
export function FormStack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-4", className)}>{children}</div>;
}

// ---------------------------------------------------------------- surfaces

export function Card({
  children,
  className,
  title,
  description,
  actions,
  variant = "default",
  contentClassName,
  ...rest
}: Omit<ComponentProps<"div">, "title"> & {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  variant?: "default" | "secondary" | "tertiary" | "transparent";
  contentClassName?: string;
}) {
  // Layout utilities on a Card describe its content, not its frame.
  const layout =
    /^(sm:|md:|lg:|xl:)?(grid|flex|inline-flex|grid-cols-|gap-|items-|justify-|space-y-|space-x-|divide-|columns-)/;
  const own = (className ?? "").split(/\s+/).filter((c) => c && !layout.test(c));
  const inner = (className ?? "").split(/\s+/).filter((c) => c && layout.test(c));
  const both = Boolean(title && description && actions);
  const frame = {
    default: "border border-border bg-surface",
    secondary: "border border-border bg-surface-secondary",
    tertiary: "bg-default",
    transparent: "",
  }[variant];
  return (
    // min-w-0: in a grid, a wide table inside scrolls in the card instead of widening the page
    <section
      data-slot="card"
      className={cn("flex min-w-0 flex-col gap-4 rounded-card p-5", frame, own.join(" "))}
      {...rest}
    >
      {title || actions ? (
        // on a phone the description takes the whole width under the title and the buttons
        <header
          className={cn(
            "flex flex-wrap items-start justify-between gap-x-4 gap-y-2",
            both && "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_fit-content(60%)]",
          )}
        >
          <div className={cn("min-w-0 flex-1 basis-40", both && "max-sm:contents")}>
            {title ? (
              <h2 className="font-sans text-base font-bold text-foreground">{title}</h2>
            ) : null}
            {description ? (
              <p
                className={cn(
                  "mt-0.5 text-sm text-muted",
                  both && "max-sm:col-span-2 max-sm:row-start-2 max-sm:mt-0",
                )}
              >
                {description}
              </p>
            ) : null}
          </div>
          {actions ? (
            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>
          ) : null}
        </header>
      ) : null}
      {children == null ? null : (
        <div className={cn(inner.length ? inner.join(" ") : "block", contentClassName)}>
          {children}
        </div>
      )}
    </section>
  );
}

export function PageTitle({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h1
      className={cn(
        "font-display text-[1.875rem] leading-tight font-bold tracking-tight text-foreground",
        className,
      )}
    >
      {children}
    </h1>
  );
}

/** Title, optional description and the page's actions on one line. */
export function PageHeader({
  title,
  description,
  actions,
  crumb,
  titleOnPhone = true,
  tabs = true,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** A breadcrumb above the title, for pages inside a section (design: "Reservations / Ana Silva"). */
  crumb?: Array<{ href?: string; label: ReactNode }>;
  /** False when the phone header already says it (a section's front page). */
  titleOnPhone?: boolean;
  /** False on a record page under a crumb (one reservation, a new one): the section tabs stay away. */
  tabs?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5">
      {crumb ? <Breadcrumbs items={crumb} className="-mb-2 text-[13px] print:hidden" /> : null}
      <div
        className={cn(
          "flex flex-wrap items-end justify-between gap-4",
          // nothing to see in this row on a phone: it gives back the gap below it
          !titleOnPhone && !actions && "max-lg:-mb-5 print:mb-0",
        )}
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          <PageTitle
            className={titleOnPhone ? undefined : "sr-only lg:not-sr-only print:not-sr-only"}
          >
            {title}
          </PageTitle>
          {description ? (
            <p
              className={cn("max-w-[640px] text-sm text-muted", !titleOnPhone && "hidden lg:block")}
            >
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 print:hidden">{actions}</div>
        ) : null}
      </div>
      {tabs ? <SectionTabsSlot /> : <div className="section-tabs-slot hidden" aria-hidden="true" />}
      {children}
    </div>
  );
}

/** Where this page sits: every crumb but the last is a link back up (Krug's trunk test). */
export function Breadcrumbs({
  items,
  className,
}: {
  items: Array<{ href?: string; label: ReactNode }>;
  className?: string;
}) {
  return (
    <nav aria-label="Breadcrumb" className={cn("text-sm text-muted", className)}>
      <ol className="flex flex-wrap items-center gap-1.5">
        {items.map((it, i) => (
          <li key={i} className="flex items-center gap-1.5">
            {i > 0 ? (
              <span aria-hidden="true" className="text-muted/60">
                /
              </span>
            ) : null}
            {it.href ? (
              <NextLink href={it.href} className="hover:text-foreground hover:underline">
                <bdi>{it.label}</bdi>
              </NextLink>
            ) : (
              <span className="text-foreground" aria-current="page">
                <bdi>{it.label}</bdi>
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h2 className={cn("font-sans text-base font-bold text-foreground", className)}>{children}</h2>
  );
}

const alertTones = {
  error: "border-danger/30 bg-danger-soft text-danger-soft-foreground",
  success: "border-success/30 bg-success-soft text-success-soft-foreground",
  info: "border-accent/30 bg-accent-soft text-accent-soft-foreground",
  warning: "border-warning/30 bg-warning-soft text-warning-soft-foreground",
  default: "border-border bg-surface-secondary text-foreground",
} as const;

/**
 * A message box. Errors interrupt (role="alert"); other tones are a polite status. A banner that
 * stays on every page (billing, impersonation) passes `live={false}` so it is not re-announced on
 * each navigation (WCAG 4.1.3).
 */
export function Alert({
  children,
  tone = "error",
  title,
  className,
  live = true,
  ...rest
}: Omit<ComponentProps<"div">, "title"> & {
  children?: ReactNode;
  tone?: keyof typeof alertTones;
  title?: ReactNode;
  live?: boolean;
}) {
  return (
    <div
      role={live ? (tone === "error" ? "alert" : "status") : undefined}
      className={cn("alert rounded-control border px-4 py-3 text-sm", alertTones[tone], className)}
      {...rest}
    >
      {title ? <p className="font-semibold">{title}</p> : null}
      {children ? <div className={cn(title && "mt-0.5")}>{children}</div> : null}
    </div>
  );
}

export type ChipColor = "default" | "accent" | "success" | "warning" | "danger" | "info" | "dark";

const chipSoft: Record<ChipColor, string> = {
  default: "bg-default text-muted",
  accent: "bg-accent-soft text-accent-soft-foreground",
  success: "bg-success-soft text-success-soft-foreground",
  warning: "bg-warning-soft text-warning-soft-foreground",
  danger: "bg-danger-soft text-danger-soft-foreground",
  info: "bg-info-soft text-info-soft-foreground",
  dark: "bg-foreground text-background",
};
const chipSolid: Record<ChipColor, string> = {
  default: "bg-foreground text-background",
  accent: "bg-accent text-accent-foreground",
  success: "bg-success text-white",
  warning: "bg-warning text-white",
  danger: "bg-danger text-white",
  info: "bg-info text-white",
  dark: "bg-foreground text-background",
};

export function Chip({
  children,
  color = "default",
  variant = "soft",
  size = "md",
  className,
  ...rest
}: Omit<ComponentProps<"span">, "children"> & {
  children: ReactNode;
  color?: ChipColor;
  variant?: "soft" | "primary" | "secondary" | "tertiary";
  size?: "sm" | "md" | "lg";
}) {
  const look =
    variant === "primary"
      ? chipSolid[color]
      : variant === "secondary"
        ? cn("border border-current bg-transparent", chipSoft[color].split(" ")[1])
        : chipSoft[color];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full font-semibold whitespace-nowrap",
        size === "sm"
          ? "h-5 px-2 text-[11px]"
          : size === "lg"
            ? "h-7 px-3 text-sm"
            : "h-6 px-2.5 text-xs",
        look,
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

/** The sync-state language: mint synced, sky in flight, amber attention, rose failed. */
export function StateChip({ state, children }: { state: string; children?: ReactNode }) {
  const color: ChipColor =
    /synced|live|paid|approved|active|confirmed|done|clean|verified|healthy|sent/.test(state)
      ? "success"
      : /pending|in_flight|syncing|draft|queued|new|hold|provisioning/.test(state)
        ? "accent"
        : /conflict|drift|attention|warning|expiring|snoozed|past_due|degraded/.test(state)
          ? "warning"
          : /fail|error|cancel|revoked|expired|suspended|breach|dirty|down/.test(state)
            ? "danger"
            : "default";
  return (
    <Chip color={color} size="sm">
      {children ?? state}
    </Chip>
  );
}

/**
 * A page with nothing in it yet says what the page is for and offers the one action
 * that fills it; `preview` shows the feature working, so an empty page reads as
 * "not started" rather than "broken".
 */
export function EmptyState({
  title,
  description,
  action,
  preview,
  className,
  ...rest
}: ComponentProps<"div"> & {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  preview?: ReactNode;
}) {
  if (preview)
    return (
      <div
        className={cn(
          "grid items-center gap-8 px-1 py-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]",
          className,
        )}
        {...rest}
      >
        <div>
          <p className="font-display text-xl font-bold text-foreground">{title}</p>
          {description ? (
            <p className="mt-2 text-sm leading-relaxed text-muted">{description}</p>
          ) : null}
          {action ? <div className="mt-4">{action}</div> : null}
        </div>
        <div
          // an illustration, not data: dashed, faded and inert so nobody reads it as theirs
          className="pointer-events-none select-none rounded-card border border-dashed border-border bg-surface-secondary p-4 opacity-70 grayscale-[30%]"
          aria-hidden="true"
        >
          {preview}
        </div>
      </div>
    );
  return (
    <div className={cn("flex flex-col items-start gap-1 px-1 py-4", className)} {...rest}>
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {description ? <p className="text-sm text-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- tables

/** Up to which width of the window the rows of a table are cards instead (globals.css). */
type CardsUpTo = "phone" | "tablet";
/** What a cell is when its row is a card: `table-cards` in globals.css says how each one looks. */
type CardPart = "title" | "aside" | "meta" | "tag" | "wide" | "hide";

const CARDS: Record<CardsUpTo, { table: string; frame: string }> = {
  phone: {
    table: "max-sm:table-cards",
    frame:
      "max-sm:in-data-[slot=card]:overflow-visible max-sm:in-data-[slot=card]:rounded-none max-sm:in-data-[slot=card]:border-0 max-sm:in-data-[slot=card]:bg-transparent max-sm:in-data-[slot=card]:[--cards-x:0rem]",
  },
  tablet: {
    table: "max-lg:table-cards",
    frame:
      "max-lg:in-data-[slot=card]:overflow-visible max-lg:in-data-[slot=card]:rounded-none max-lg:in-data-[slot=card]:border-0 max-lg:in-data-[slot=card]:bg-transparent max-lg:in-data-[slot=card]:[--cards-x:0rem]",
  },
};

/**
 * Tables are server-rendered markup: a bordered frame that scrolls sideways
 * when it must, a quiet header row, hairlines between rows. No client
 * JavaScript, so a list rendered once per request costs nothing more. With
 * `cards`, the rows of a narrow window are cards: give each `Td` the `label`
 * of its column or say with `card` which part of the card it is.
 */
export function Table({
  children,
  className,
  variant = "primary",
  dense,
  cards,
  ...rest
}: ComponentProps<"table"> & {
  variant?: "primary" | "secondary";
  dense?: boolean;
  cards?: CardsUpTo;
}) {
  return (
    <div
      className={cn(
        "overflow-x-auto rounded-card border border-border print:overflow-visible print:border-0",
        variant === "secondary" ? "bg-surface-secondary" : "bg-surface",
        cards && CARDS[cards].frame,
      )}
    >
      <table
        role="table"
        className={cn(
          "w-full border-collapse text-sm text-foreground",
          dense ? "[&_td]:py-2 [&_th]:py-2" : "[&_td]:py-3.5 [&_th]:py-3",
          cards && CARDS[cards].table,
          className,
        )}
        {...rest}
      >
        {children}
      </table>
    </div>
  );
}
export function THead({ children, className, ...rest }: ComponentProps<"thead">) {
  return (
    <thead
      role="rowgroup"
      className={cn("bg-surface-secondary text-xs text-muted", className)}
      {...rest}
    >
      {children}
    </thead>
  );
}
export function TBody({ children, className, ...rest }: ComponentProps<"tbody">) {
  return (
    <tbody role="rowgroup" className={cn("[&_tr:last-child_td]:border-b-0", className)} {...rest}>
      {children}
    </tbody>
  );
}
export function Tr({ children, className, ...rest }: ComponentProps<"tr">) {
  return (
    <tr
      role="row"
      className={cn("transition-colors hover:bg-surface-secondary/60", className)}
      {...rest}
    >
      {children}
    </tr>
  );
}
export function Th({ children, className, ...rest }: ComponentProps<"th">) {
  return (
    <th
      role="columnheader"
      className={cn(
        "border-b border-border px-4 text-start font-semibold whitespace-nowrap",
        className,
      )}
      {...rest}
    >
      {children}
    </th>
  );
}
export function Td({
  children,
  className,
  label,
  card,
  ...rest
}: ComponentProps<"td"> & { label?: string; card?: CardPart }) {
  return (
    <td
      role="cell"
      data-label={label}
      data-card={card}
      className={cn("border-b border-border/70 px-4 align-top", className)}
      {...rest}
    >
      {label !== undefined || card ? <div>{children}</div> : children}
    </td>
  );
}

export type Column =
  | string
  | {
      label: ReactNode;
      align?: "start" | "end" | "center";
      className?: string;
      card?: CardPart;
    };

/**
 * Columns and rows in, a finished table out, with an empty state. On a phone the rows of a table
 * with more than three columns are cards: the first column is the title, one without a name takes
 * the full width, the others are lines with their name in front, unless a column's `card` says
 * better. `cards={false}` keeps the table.
 */
export function DataTable({
  columns,
  rows,
  empty,
  rowKey,
  rowTestId,
  className,
  variant,
  dense,
  testId,
  cards = columns.length > 3 ? "phone" : false,
}: {
  columns: Column[];
  rows: ReactNode[][];
  empty?: ReactNode;
  rowKey?: (row: ReactNode[], index: number) => string;
  rowTestId?: string;
  className?: string;
  variant?: "primary" | "secondary";
  dense?: boolean;
  testId?: string;
  cards?: CardsUpTo | false;
}) {
  const cols: Exclude<Column, string>[] = columns.map((c) =>
    typeof c === "string" ? { label: c } : c,
  );
  const align = (a?: "start" | "end" | "center") =>
    a === "end" ? "text-end tabular-nums" : a === "center" ? "text-center" : "";
  const named = cols.some((c) => c.card === "title");
  const parts = cols.map((c, i) => {
    const label = labelText(c.label);
    const card = c.card ?? (i === 0 && !named ? "title" : label === "" ? "wide" : undefined);
    return { card, label: card ? undefined : label };
  });
  // a dash fills a gap in a table; a card leaves the line out
  const nothing = (cell: ReactNode) =>
    cell == null || cell === false || cell === "" || cell === "—";
  return (
    <Table
      className={className}
      variant={variant}
      dense={dense}
      data-testid={testId}
      {...(cards ? { cards } : {})}
    >
      <THead>
        <Tr className="hover:bg-transparent">
          {cols.map((c, i) => (
            <Th key={i} className={cn(align(c.align), c.className)}>
              {c.label}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {rows.length === 0 ? (
          <Tr>
            <Td colSpan={cols.length} className="text-muted">
              {empty ?? "—"}
            </Td>
          </Tr>
        ) : (
          rows.map((r, i) => (
            <Tr key={rowKey ? rowKey(r, i) : i} data-testid={rowTestId}>
              {r.map((cell, j) => (
                <Td
                  key={j}
                  className={cn(align(cols[j]?.align), cols[j]?.className)}
                  {...(cards ? (nothing(cell) ? { card: "hide" } : parts[j]) : {})}
                >
                  {parts[j]?.card === "title" && typeof cell === "string" ? (
                    <span className="max-sm:font-semibold">{cell}</span>
                  ) : (
                    cell
                  )}
                </Td>
              ))}
            </Tr>
          ))
        )}
      </TBody>
    </Table>
  );
}

/** A definition list for facts about one thing: label on the left, value on the right. */
export function Facts({
  items,
  className,
}: {
  items: Array<[ReactNode, ReactNode]>;
  className?: string;
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm",
        className,
      )}
    >
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 wrap-anywhere text-foreground">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A big number with a small label, in its own card. */
export function Stat({
  label,
  value,
  hint,
  className,
  testId,
  href,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
  testId?: string;
  /** A tile that opens its list: one link, with a hover state and a visible focus ring. */
  href?: string;
}) {
  const box = cn(
    "flex min-w-0 flex-col gap-1 rounded-card border border-border bg-surface px-4.5 py-4",
    href && "transition-colors hover:border-accent/40",
    className,
  );
  const inner = (
    <>
      <span className="text-xs font-semibold text-muted">{label}</span>
      <span className="font-display text-[1.625rem] leading-none font-bold tracking-tight text-foreground tabular-nums">
        {value}
      </span>
      {hint ? <span className="text-xs text-muted">{hint}</span> : null}
    </>
  );
  if (href)
    return (
      <NextLink href={href} className={box} data-testid={testId}>
        {inner}
      </NextLink>
    );
  return (
    <div className={box} data-testid={testId}>
      {inner}
    </div>
  );
}

export { SectionTabs, SectionTabsContext, SectionTabsSlot, type SectionTab } from "./section-tabs";
import { SectionTabsSlot } from "./section-tabs";
// ConsoleHotkeys is imported from "./hotkeys" directly: re-exported here, it put cmdk on every page
export { OPEN_PALETTE_EVENT } from "./palette-event";
export { announce, ConfirmSubmit, KeptForm, SubmitButton } from "./submit";
export { Dialog } from "./dialog";
export { Figure } from "./figure";
export { Segmented } from "./segmented";
export { Choices } from "./choices";
export { Switch } from "./switch";
export { useToast, type ToastMessage } from "./toast";
export type { PaletteItem, PaletteLabels } from "./command-palette";
