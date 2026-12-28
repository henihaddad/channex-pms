"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Call {
  name: string;
  run: () => Promise<unknown>;
  settle: (value: unknown) => void;
  fail: (reason: unknown) => void;
}

export type Send = <T>(name: string, run: () => Promise<T>) => Promise<T | null>;

/** Nobody heard it, as opposed to an answer that says no. */
const unheard = (e: unknown): boolean => !navigator.onLine || e instanceof TypeError;

/**
 * What somebody does in a flat without a signal (CLN-4). Calls run one after the other, in the
 * order in which they were made. One that finds no connection waits here and is made again by
 * itself; of several with the same name only the last is made, and the others end with null.
 * `waiting` counts what the host has not heard yet.
 */
export function useOutbox(): { waiting: number; send: Send } {
  const calls = useRef<Call[]>([]);
  const busy = useRef(false);
  const [waiting, setWaiting] = useState(0);

  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (let next = calls.current[0]; next; next = calls.current[0]) {
        try {
          const value = await next.run();
          calls.current.shift();
          next.settle(value);
        } catch (e) {
          if (unheard(e)) {
            setWaiting(calls.current.length);
            return;
          }
          calls.current.shift();
          next.fail(e);
        }
      }
      setWaiting(0);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    const again = () => void flush();
    // a phone says "online" before the connection carries anything: ask again now and then
    const id = window.setInterval(() => {
      if (calls.current.length > 0) again();
    }, 8_000);
    window.addEventListener("online", again);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", again);
    };
  }, [flush]);

  useEffect(() => {
    if (waiting === 0) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [waiting]);

  const send = useCallback<Send>(
    <T>(name: string, run: () => Promise<T>) =>
      new Promise<T | null>((settle, fail) => {
        // the first may be on its way already, and cannot be taken back
        const [first, ...rest] = calls.current;
        for (const old of rest) if (old.name === name) old.settle(null);
        calls.current = [
          ...(first ? [first] : []),
          ...rest.filter((x) => x.name !== name),
          { name, run, settle: settle as Call["settle"], fail },
        ];
        if (!navigator.onLine) setWaiting(calls.current.length);
        void flush();
      }),
    [flush],
  );
  return { waiting, send };
}
