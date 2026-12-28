"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "./cn";

/**
 * A native modal dialog driven by state: it traps focus, closes on Escape or a press outside
 * and gives focus back to whatever opened it. `side` is a panel against the end edge, for
 * things that are read next to the page rather than instead of it.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  placement = "center",
  className,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  placement?: "center" | "side";
  className?: string;
  testId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? bodyId : undefined}
      onClose={onClose}
      onClick={(e) => {
        // the dialog's own box is its content; a press on the element itself is the backdrop
        if (e.target === ref.current) onClose();
      }}
      data-testid={testId}
      className={cn(
        "border border-border bg-surface p-0 text-foreground shadow-float backdrop:bg-foreground/40",
        placement === "center"
          ? "m-auto max-h-[min(90dvh,48rem)] w-[min(30rem,calc(100vw-2rem))] rounded-card"
          : "ms-auto me-0 mt-0 h-dvh max-h-none w-[min(28rem,100vw)] border-y-0 border-e-0",
        className,
      )}
    >
      {open ? (
        <div className={cn("flex flex-col gap-4 p-5", placement === "side" && "min-h-full")}>
          <header>
            <h2 id={titleId} className="font-display text-lg font-bold">
              {title}
            </h2>
            {description ? (
              <div id={bodyId} className="mt-1.5 text-sm leading-relaxed text-muted">
                {description}
              </div>
            ) : null}
          </header>
          {children}
          {footer ? (
            <footer
              className={cn(
                // however long it is, its buttons stay in view
                "sticky bottom-0 -mx-5 mt-auto -mb-5 flex flex-wrap justify-end gap-2 bg-surface px-5",
                placement === "side"
                  ? "border-t border-border py-3.5"
                  : "pt-1 pb-5 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-linear-to-t before:from-surface before:to-transparent",
              )}
            >
              {footer}
            </footer>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}
