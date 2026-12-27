import { cn } from "./cn";

/**
 * Shared classes for every text-like control: input, textarea, select, date. The edge uses the
 * control border (3:1, WCAG 1.4.11) and focus keeps the global 2px accent outline (2.4.7).
 */
export const controlClasses =
  "block w-full min-w-0 rounded-control border border-border-control bg-surface px-3.5 text-sm text-foreground placeholder:text-muted/80 focus:border-accent disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger";

/** A filter in a row of filters: one of them is on. `warning` is for one that says something is wrong. */
export const pillClasses = (active: boolean, tone: "plain" | "warning" = "plain"): string =>
  cn(
    "inline-flex h-8.5 shrink-0 items-center rounded-full border px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors",
    active
      ? "border-foreground bg-foreground text-background"
      : tone === "warning"
        ? "border-warning/60 bg-warning-soft text-warning-soft-foreground hover:border-warning"
        : "border-border-control bg-surface text-muted hover:text-foreground",
  );

export const controlHeight = { sm: "h-8 text-xs px-3", md: "h-10.5" } as const;
