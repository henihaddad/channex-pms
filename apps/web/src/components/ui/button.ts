import { cn } from "./cn";

export type ButtonVariant =
  "primary" | "secondary" | "tertiary" | "outline" | "ghost" | "soft" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const base =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-foreground hover:bg-accent/90",
  secondary: "border border-border-control bg-surface text-foreground hover:bg-default",
  tertiary: "bg-default text-foreground hover:bg-border",
  outline: "border border-foreground/60 text-foreground hover:bg-default",
  ghost: "text-muted hover:bg-default hover:text-foreground",
  soft: "bg-accent-soft text-accent-soft-foreground hover:bg-accent-soft/70",
  danger: "border border-danger text-danger hover:bg-danger-soft",
};

const sizes: Record<ButtonSize, string> = {
  // a finger needs 44px (the cleaner and the front desk work on phones); a mouse keeps the design's size
  sm: "h-8 px-3 text-xs pointer-coarse:min-h-11",
  md: "h-9.5 px-4 text-sm pointer-coarse:min-h-11",
  lg: "h-11 px-5 text-sm",
};

/** Across the whole width, a long name breaks into two lines instead of running off a phone. */
const wide: Record<ButtonSize, string> = {
  sm: "h-auto min-h-8 w-full py-1 text-center whitespace-normal",
  md: "h-auto min-h-9.5 w-full py-1.5 text-center whitespace-normal",
  lg: "h-auto min-h-11 w-full py-2 text-center whitespace-normal",
};

/** For a label with a name somebody typed: as wide as its words, and in two lines before it is wider than its place. */
export const longLabel = "h-auto min-h-9.5 max-w-full py-1.5 text-center whitespace-normal";

/** The one set of classes a button, a link that looks like one, and an anchor share. */
export function buttonClasses(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
  className?: string,
  fullWidth?: boolean,
): string {
  return cn(base, variants[variant], sizes[size], fullWidth && wide[size], className);
}
