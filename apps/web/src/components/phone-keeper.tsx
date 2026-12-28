"use client";

import { useEffect } from "react";
import { keepPhoneAction } from "@/app/(console)/phone/phone.actions";
import {
  canRing,
  isApp,
  isMarked,
  setInstallOffer,
  setMark,
  subscribe,
  type InstallOffer,
} from "@/lib/phone-browser";

const TOLD = "pms.phone.told";

/** Whether this window has told the server already; without storage it is told on every page. */
const told = (): boolean => {
  try {
    return sessionStorage.getItem(TOLD) !== null;
  } catch {
    return false;
  }
};
const setTold = (now: boolean) => {
  try {
    if (now) sessionStorage.setItem(TOLD, "1");
    else sessionStorage.removeItem(TOLD);
  } catch {
    // no storage
  }
};

/**
 * What the console does for the phone it runs on (spec 09 §9.13), without showing anything: when it
 * opens it tells the server where this browser can be rung, because a browser changes that address
 * by itself now and then; it keeps the number on the app's icon true; and it holds on to the
 * browser's offer to install the app until somebody wants it.
 */
export function PhoneKeeper({
  who,
  publicKey,
  waiting,
}: {
  who: string;
  publicKey: string;
  /** Conversations nobody has read: the number on the icon. */
  waiting: number;
}) {
  useEffect(() => {
    const on = canRing() && Notification.permission === "granted" && isMarked(who);
    if ("serviceWorker" in navigator && (on || isApp()))
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    if (!on || told()) return;
    subscribe(publicKey)
      .then(keepPhoneAction)
      .then((wanted) => (wanted ? setTold(true) : setMark(who, false)))
      // offline, or signed out in the meantime: the next time then
      .catch(() => undefined);
  }, [who, publicKey]);
  // signing out makes this phone silent: whoever signs in here next tells it again
  useEffect(() => () => setTold(false), []);

  useEffect(() => {
    if (!("setAppBadge" in navigator)) return;
    (waiting > 0 ? navigator.setAppBadge(waiting) : navigator.clearAppBadge()).catch(
      () => undefined,
    );
  }, [waiting]);

  useEffect(() => {
    const offered = (e: Event) => {
      e.preventDefault();
      setInstallOffer(e as InstallOffer);
    };
    const installed = () => setInstallOffer(null);
    window.addEventListener("beforeinstallprompt", offered);
    window.addEventListener("appinstalled", installed);
    return () => {
      window.removeEventListener("beforeinstallprompt", offered);
      window.removeEventListener("appinstalled", installed);
    };
  }, []);
  return null;
}
