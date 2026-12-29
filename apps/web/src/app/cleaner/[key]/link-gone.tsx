"use client";

import { useEffect } from "react";
import { forgetDays } from "../kept";

/**
 * What the phone kept for when there is no signal goes with the link: the page, and the days with
 * their door codes. What the office has not heard yet stays, and is sent by the next link.
 */
export function LinkGone() {
  useEffect(() => {
    forgetDays();
    const page = window.location.pathname.split("/").slice(0, 3).join("/");
    void (async () => {
      const worker = await navigator.serviceWorker?.getRegistration(page);
      if (worker && new URL(worker.scope).pathname === page) await worker.unregister();
      for (const name of await caches.keys()) await (await caches.open(name)).delete(page);
    })().catch(() => undefined);
  }, []);
  return null;
}
