"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "./cn";

/** Whether the pointer is beside the dialog's box, on its backdrop. */
function beside(e: MouseEvent, box: HTMLElement): boolean {
  const r = box.getBoundingClientRect();
  return (
    e.target === box &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  );
}

/**
 * A native modal dialog driven by state: it traps focus, closes on Escape or a press outside
 * and gives focus back to whatever opened it. `side` is a panel against the end edge, for
 * things that are read next to the page rather than instead of it; on a phone it covers the
 * page, so there is no outside to press and it carries a cross that stays in view.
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
  const t = useTranslations("system");
  const ref = useRef<HTMLDialogElement>(null);
  const side = placement === "side";
  const titleId = useId();
  const bodyId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  // The press has to begin outside, too: who selects text in a field, or drags the scroll bar, and
  // lets go beside the box is still at work, and closing would throw away what they typed.
  const began = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const down = (e: PointerEvent) => {
      began.current = beside(e, el);
    };
    const click = (e: MouseEvent) => {
      if (began.current && beside(e, el)) onClose();
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("click", click);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("click", click);
    };
  }, [onClose]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? bodyId : undefined}
      onClose={(e) => {
        // React also tells it that a dialog inside it was closed
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid={testId}
      className={cn(
        "border border-border bg-surface p-0 text-foreground shadow-float backdrop:bg-foreground/40",
        side
          ? "ms-auto me-0 mt-0 h-dvh max-h-none w-[min(28rem,100vw)] border-y-0 border-e-0"
          : "m-auto max-h-[min(90dvh,48rem)] w-[min(30rem,calc(100vw-2rem))] rounded-card",
        className,
      )}
    >
      {open ? (
        <div className={cn("flex flex-col gap-4 p-5", side && "min-h-full")}>
          <header className={cn(side && "contents")}>
            <div
              className={cn(
                side &&
                  "sticky top-0 z-10 -mx-5 -mt-5 -mb-2 flex items-start gap-3 bg-surface px-5 pt-5 pb-2",
              )}
            >
              <h2
                id={titleId}
                className="min-w-0 flex-1 font-display text-lg font-bold wrap-anywhere"
              >
                {title}
              </h2>
              {side ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t("close")}
                  className="-me-2 -mt-1 grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-default hover:text-foreground pointer-coarse:-mt-2 pointer-coarse:size-11"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="size-4.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              ) : null}
            </div>
            {description ? (
              <div
                id={bodyId}
                className={cn("text-sm leading-relaxed text-muted", side ? "-mt-2" : "mt-1.5")}
              >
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
                side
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
