import { useSyncExternalStore } from "react";

const EVENT = "pms:remember";
const subscribe = (cb: () => void): (() => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};

/** An on or off choice kept in this browser; the server renders the fallback. */
export function useRemembered(key: string, fallback: boolean): [boolean, (on: boolean) => void] {
  const read = (): boolean => {
    try {
      const v = window.localStorage.getItem(key);
      return v === null ? fallback : v === "1";
    } catch {
      return fallback;
    }
  };
  const on = useSyncExternalStore(subscribe, read, () => fallback);
  const set = (v: boolean): void => {
    try {
      window.localStorage.setItem(key, v ? "1" : "0");
    } catch {
      // private browsing without storage: the choice lasts as long as the page
    }
    window.dispatchEvent(new Event(EVENT));
  };
  return [on, set];
}
