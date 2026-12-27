"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { Stay } from "@/components/calendar-shared";

export interface Dragged {
  stay: Stay;
  x: number;
  y: number;
  /** The room type whose row the pointer is over. */
  over: string | null;
}

/** So far the pointer may shake before a press is a drag. */
const SLACK = 6;
/** Within this many pixels of the edge the calendar scrolls along. */
const EDGE = 44;

const rowUnder = (x: number, y: number): string | null =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-room-type]")?.dataset.roomType ??
  null;

/**
 * Picks a stay up and drops it on another row (spec 08 §8.4b). A mouse or a pen only: a finger
 * scrolls. The stay's own page and the right-click menu move it without dragging (WCAG 2.5.7).
 */
export function useStayDrag(
  scroller: RefObject<HTMLElement | null>,
  drop: (stay: Stay, roomTypeId: string) => void,
) {
  const [held, setHeld] = useState<{ stay: Stay; x: number; y: number } | null>(null);
  const [at, setAt] = useState<Omit<Dragged, "stay"> | null>(null);
  /** The click that ends a drag is no click on the stay. */
  const swallow = useRef(false);
  const onDrop = useEffectEvent(drop);

  const grab = useCallback((e: ReactPointerEvent, stay: Stay) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    setHeld({ stay, x: e.clientX, y: e.clientY });
  }, []);

  useEffect(() => {
    if (!held) return;
    let last: { x: number; y: number } | null = null;
    let frame = 0;
    const follow = () => {
      if (last) setAt({ ...last, over: rowUnder(last.x, last.y) });
    };
    const scrollAlong = () => {
      const box = scroller.current;
      if (box && last) {
        const r = box.getBoundingClientRect();
        const by = last.y < r.top + EDGE ? -8 : last.y > r.bottom - EDGE ? 8 : 0;
        const before = box.scrollTop;
        box.scrollTop += by;
        if (box.scrollTop !== before) follow();
      }
      frame = requestAnimationFrame(scrollAlong);
    };
    const end = (target: string | null) => {
      if (last) {
        swallow.current = true;
        setTimeout(() => {
          swallow.current = false;
        }, 0);
        if (target && target !== held.stay.roomTypeId) onDrop(held.stay, target);
      }
      setAt(null);
      setHeld(null);
    };
    const move = (e: PointerEvent) => {
      if (!last) {
        if (Math.hypot(e.clientX - held.x, e.clientY - held.y) < SLACK) return;
        frame = requestAnimationFrame(scrollAlong);
      }
      last = { x: e.clientX, y: e.clientY };
      follow();
    };
    const up = (e: PointerEvent) => end(last ? rowUnder(e.clientX, e.clientY) : null);
    const cancel = () => end(null);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      cancel();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
    };
  }, [held, scroller]);

  const dragged: Dragged | null = held && at ? { stay: held.stay, ...at } : null;
  return { dragged, grab, swallow };
}
