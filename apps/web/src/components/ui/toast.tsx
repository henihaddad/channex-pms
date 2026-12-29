"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "./cn";

export interface ToastMessage {
  text: string;
  error?: boolean;
  /** One way back: the label and what it does. The toast stays until it is used or replaced. */
  action?: { label: string; run: () => void | Promise<void> };
}

/** Every part of a page speaks in the same place, so whoever spoke before makes room. */
let makeRoom: (() => void) | null = null;

/** What just happened, and its undo: `const [toast, show] = useToast()`, then render `{toast}`. */
export function useToast(): [ReactNode, (m: ToastMessage | null) => void] {
  const [message, setMessage] = useState<ToastMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setBusy(false);
    setMessage(null);
  }, []);
  const show = useCallback(
    (m: ToastMessage | null) => {
      clear();
      if (!m) return;
      if (makeRoom !== clear) makeRoom?.();
      makeRoom = clear;
      setMessage(m);
      // an undo needs time to be found (WCAG 2.2.1); a plain confirmation does not
      timer.current = setTimeout(() => setMessage(null), m.action ? 20_000 : 6_000);
    },
    [clear],
  );
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (makeRoom === clear) makeRoom = null;
    },
    [clear],
  );
  const node = (
    <div
      role={message?.error ? "alert" : "status"}
      className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 lg:bottom-6"
    >
      {message ? (
        <div
          data-testid="toast"
          className={cn(
            "pointer-events-auto flex max-w-lg items-center gap-4 rounded-2xl px-4.5 py-3 text-sm font-medium shadow-float",
            message.error ? "bg-danger text-white" : "bg-foreground text-background",
          )}
        >
          <span>{message.text}</span>
          {message.action ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void message.action!.run();
              }}
              data-testid="toast-action"
              className="shrink-0 rounded-full bg-white/15 px-3 py-1.5 font-bold hover:bg-white/25 disabled:opacity-60 pointer-coarse:min-h-11"
            >
              {message.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  return [node, show];
}
