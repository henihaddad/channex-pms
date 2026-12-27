"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button, cn } from "@/components/ui";

/**
 * One thing that needs somebody: the fact, what we would do about it, and the button that does
 * it. "See and change" opens the same fix in detail right below.
 */
export function NeedRow({
  id,
  title,
  sub,
  tone = "default",
  actions,
  open,
  onToggle,
  toggleLabel,
  detailsFirst = false,
  error,
  children,
}: {
  id: string;
  title: ReactNode;
  sub?: ReactNode;
  tone?: "danger" | "warning" | "default";
  actions?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  /** The words of the button that opens the details; it closes them again. */
  toggleLabel?: string;
  /** The details are where it gets done, so their button is the one that stands out. */
  detailsFirst?: boolean;
  error?: string | null;
  children?: ReactNode;
}) {
  const t = useTranslations("today");
  const panel = useId();
  return (
    <li
      className="border-b border-border/70 py-3.5 first:pt-0 last:border-b-0 last:pb-0"
      data-testid="need"
      data-need={id}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="flex min-w-0 flex-[1_1_17rem] gap-3">
          <span
            aria-hidden="true"
            className={cn(
              "mt-1.75 h-2 w-2 shrink-0 rounded-full",
              tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-badge" : "bg-accent",
            )}
          />
          <div className="min-w-0">
            <h3 className="font-sans text-sm leading-snug font-semibold">{title}</h3>
            {sub ? <p className="mt-0.5 text-[13px] leading-snug text-muted">{sub}</p> : null}
          </div>
        </div>
        {actions || onToggle ? (
          <div className="flex flex-wrap items-center gap-2 ps-5 sm:ps-0">
            {actions}
            {onToggle ? (
              <Button
                variant={actions && !detailsFirst ? "ghost" : "secondary"}
                size="sm"
                onClick={onToggle}
                aria-expanded={open}
                aria-controls={open ? panel : undefined}
                data-testid={`look-${id}`}
              >
                {open ? t("close") : (toggleLabel ?? t("look"))}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2 ps-5 text-[13px] font-medium text-danger">
          {error}
        </p>
      ) : null}
      {open ? (
        <div
          id={panel}
          className="mt-3 rounded-2xl border border-border bg-surface-secondary p-3.5"
          data-testid={`panel-${id}`}
        >
          {children}
        </div>
      ) : null}
    </li>
  );
}

/** What was just done, in place of what needed doing, with its way back. */
export function DoneRow({
  id,
  text,
  note,
  onUndo,
  busy,
  error,
}: {
  id: string;
  text: string;
  note?: string | undefined;
  onUndo?: (() => void) | undefined;
  busy: boolean;
  error?: string | null;
}) {
  const t = useTranslations("today");
  const row = useRef<HTMLLIElement>(null);
  // the button that was pressed is gone: whoever works by keyboard goes on from here
  useEffect(() => row.current?.focus({ preventScroll: true }), []);
  return (
    <li
      ref={row}
      tabIndex={-1}
      className="border-b border-border/70 py-3.5 outline-none first:pt-0 last:border-b-0 last:pb-0"
      data-testid="need-done"
      data-need={id}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_17rem] gap-2.5">
          <span
            aria-hidden="true"
            className="mt-px grid h-4.5 w-4.5 shrink-0 place-items-center rounded-full bg-success-soft text-[11px] font-bold text-success-soft-foreground"
          >
            ✓
          </span>
          <div className="min-w-0 text-sm leading-snug">
            <p>{text}</p>
            {note ? <p className="mt-0.5 text-[13px] text-muted">{note}</p> : null}
          </div>
        </div>
        {onUndo ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onUndo}
            disabled={busy}
            data-testid={`undo-${id}`}
          >
            {t("undo")}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2 ps-7 text-[13px] font-medium text-danger">
          {error}
        </p>
      ) : null}
    </li>
  );
}
