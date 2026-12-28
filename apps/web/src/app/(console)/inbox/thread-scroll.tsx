"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * The messages of a conversation, opened where a person reads: at the guest's last message with
 * whatever follows it, never at the top of a long history. A new message brings it into view again.
 * `fromTop`: on a phone, where the page itself scrolls, what stands above the messages is read first.
 */
export function ThreadScroll({
  newest,
  fromTop = false,
  children,
}: {
  newest: string;
  fromTop?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const opening = useRef(fromTop);
  useEffect(() => {
    const stays = opening.current;
    opening.current = false;
    const el = box.current;
    if (!el) return;
    const last = el.querySelector<HTMLElement>("[data-last-inbound]");
    if (el.scrollHeight > el.clientHeight + 4) {
      const end = el.scrollHeight - el.clientHeight;
      // the box is `relative`, so offsets inside it are its own
      el.scrollTop = last ? Math.min(end, last.offsetTop - 12) : end;
    } else if (last && !stays && window.matchMedia("(max-width: 1023px)").matches) {
      // on a phone the page itself scrolls
      last.scrollIntoView({ block: "start" });
    }
  }, [newest]);
  return (
    <div
      ref={box}
      className="scrollbar relative flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4 lg:p-5"
      data-testid="messages"
    >
      {children}
    </div>
  );
}
