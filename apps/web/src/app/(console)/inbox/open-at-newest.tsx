"use client";

import { useEffect, useRef } from "react";

/**
 * A conversation opens at its newest message (spec 09 §9.1), and never so far down that the words of
 * a guest who waits are out of sight. On a desktop the messages have a pane of their own that starts
 * at its end; on a phone the page itself scrolls, and this takes it there. A message that arrives
 * later is followed only by somebody who is at the end already.
 */
export function OpenAtNewest({ thread, newest }: { thread: string; newest: string | null }) {
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (window.matchMedia("(min-width: 64rem)").matches) return;
    const page = document.documentElement;
    const below = page.scrollHeight - window.scrollY - window.innerHeight;
    if (opened.current === thread && below > window.innerHeight) return;
    opened.current = thread;
    // after the router has put the new page at its top
    const frame = requestAnimationFrame(() => {
      const end = page.scrollHeight - window.innerHeight;
      const words = document.querySelector("[data-guest-waits]");
      const header = document.querySelector("[data-phone-screen] > header");
      const top = words
        ? words.getBoundingClientRect().top + window.scrollY - (header?.clientHeight ?? 0) - 16
        : end;
      window.scrollTo({ top: Math.min(top, end) });
    });
    return () => cancelAnimationFrame(frame);
  }, [thread, newest]);
  return null;
}
