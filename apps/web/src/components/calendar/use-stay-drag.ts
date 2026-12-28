"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

export type DragMode = "move" | "start" | "end";
export interface StayDrag<T> {
  item: T;
  mode: DragMode;
  /** The row the bar was picked up from, and the one under the pointer now. */
  fromRow: number;
  row: number;
  /** Nights moved, later being positive in any reading direction. */
  shift: number;
}

/** A press that moves less than this is a click. */
const THRESHOLD = 5;
/** How close to the edge of the calendar a drag starts to scroll it. */
const EDGE = 40;

/**
 * Pick a bar up and carry it: with a mouse or a pen, never with a finger, which scrolls the
 * calendar (a tap opens the stay, where the same moves are fields). Escape puts it back.
 *
 * The state changes only when the bar reaches another night or row; the label that follows the
 * pointer is moved by hand (`label`), so a drag does not redraw the calendar on every pixel.
 */
export function useStayDrag<T>({
  scroller,
  rowAt,
  colW,
  rtl,
  onDrop,
}: {
  scroller: RefObject<HTMLElement | null>;
  /** The row under a height inside the scrolled content, in pixels from its top. */
  rowAt: (y: number) => number;
  colW: number;
  rtl: boolean;
  onDrop: (d: StayDrag<T>) => void;
}) {
  const [drag, setDrag] = useState<StayDrag<T> | null>(null);
  const live = useRef({ rowAt, colW, rtl, onDrop });
  useEffect(() => {
    live.current = { rowAt, colW, rtl, onDrop };
  });
  const pointer = useRef({ x: 0, y: 0 });
  const labelEl = useRef<HTMLElement | null>(null);
  const follow = () => {
    const el = labelEl.current;
    if (!el) return;
    const { x, y } = pointer.current;
    const left = Math.max(8, Math.min(x + 14, window.innerWidth - el.offsetWidth - 8));
    const top = Math.min(y + 18, window.innerHeight - el.offsetHeight - 8);
    el.style.transform = `translate(${String(left)}px, ${String(top)}px)`;
  };
  /** Put this on the label: it stays beside the pointer. */
  const label = useCallback((el: HTMLElement | null) => {
    labelEl.current = el;
    follow();
  }, []);
  const stop = useRef<(() => void) | null>(null);
  /** True right after a drag, so the click that ends it does not open the stay. */
  const moved = useRef(false);
  useEffect(() => () => stop.current?.(), []);

  const start = useCallback(
    (e: PointerEvent, item: T, mode: DragMode, fromRow: number) => {
      const box = scroller.current;
      if (!box || e.button !== 0 || e.pointerType === "touch") return;
      stop.current?.();
      const origin = { x: e.clientX, y: e.clientY, left: box.scrollLeft };
      pointer.current = { x: e.clientX, y: e.clientY };
      let last: StayDrag<T> | null = null;
      let frame = 0;
      const update = () => {
        const { x, y } = pointer.current;
        const r = box.getBoundingClientRect();
        const dx = x - origin.x + (box.scrollLeft - origin.left);
        if (!last && Math.hypot(dx, y - origin.y) < THRESHOLD) return;
        const nights = Math.round(dx / live.current.colW);
        const row = mode === "move" ? live.current.rowAt(y - r.top + box.scrollTop) : fromRow;
        const shift = live.current.rtl ? -nights : nights;
        if (!last || last.row !== row || last.shift !== shift) {
          last = { item, mode, fromRow, row, shift };
          setDrag(last);
        }
        follow();
      };
      const scroll = () => {
        frame = requestAnimationFrame(scroll);
        if (!last) return;
        const { x, y } = pointer.current;
        const r = box.getBoundingClientRect();
        const pull = (at: number, a: number, b: number): number =>
          at < a + EDGE ? -1 : at > b - EDGE ? 1 : 0;
        const [sx, sy] = [pull(x, r.left, r.right), pull(y, r.top, r.bottom)];
        if (sx === 0 && sy === 0) return;
        box.scrollBy(sx * 12, sy * 8);
        update();
      };
      const move = (ev: globalThis.PointerEvent) => {
        pointer.current = { x: ev.clientX, y: ev.clientY };
        update();
      };
      const end = (drop: boolean) => {
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        stop.current = null;
        setDrag(null);
        if (!last) return;
        moved.current = true;
        setTimeout(() => (moved.current = false), 0);
        if (drop) live.current.onDrop(last);
      };
      const up = () => end(true);
      const cancel = () => end(false);
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        end(false);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      frame = requestAnimationFrame(scroll);
      stop.current = cancel;
    },
    [scroller],
  );
  const justDragged = useCallback(() => moved.current, []);
  return { drag, start, justDragged, label };
}
