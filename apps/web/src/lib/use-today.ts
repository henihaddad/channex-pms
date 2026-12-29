"use client";

import { useSyncExternalStore } from "react";
import { localTime } from "@pms/core";

const everyMinute = (onChange: () => void): (() => void) => {
  const timer = setInterval(onChange, 60_000);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onChange);
  };
};

/**
 * The day it is at a place, also on a page that stays open: a calendar at the front desk over
 * night, or on a phone that was in a pocket since yesterday.
 */
export const useToday = (here: { today: string; zone: string }): string =>
  useSyncExternalStore(
    everyMinute,
    () => localTime(Date.now(), here.zone).date,
    () => here.today,
  );
