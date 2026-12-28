"use client";

import type { ReactNode } from "react";

/** Room the panel takes at the end of the window, for the grid to scroll its nights clear of it. */
export const DOCK_W = 368;

/**
 * What was picked on the calendar, next to it: the panel floats at the end of the window and the
 * grid stays in use beside it, so this is no dialog and traps nothing. On a narrow window it comes
 * up from the bottom, over the navigation bar's edge.
 */
export function Dock({ children }: { children: ReactNode }) {
  return (
    <div
      className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+39px)] z-40 max-h-[52dvh] overflow-y-auto overscroll-contain rounded-t-card border border-border bg-surface shadow-float lg:start-auto lg:end-6 lg:top-[76px] lg:bottom-auto lg:max-h-[calc(100dvh-92px)] lg:w-[344px] lg:rounded-card"
      data-testid="calendar-dock"
    >
      {children}
    </div>
  );
}

/**
 * On a narrow window the panel covers the lower half of the page: bring what it is about above it.
 * Beside the grid it covers nothing, and nothing moves.
 */
export function liftAboveDock(el: Element | null | undefined): void {
  if (!el || window.innerWidth >= 1024) return;
  const over = el.getBoundingClientRect().bottom - window.innerHeight * 0.36;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (over > 0) window.scrollBy({ top: over, behavior: calm ? "auto" : "smooth" });
}
