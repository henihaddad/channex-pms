"use client";

import { useEffect, useRef } from "react";
import { offerOpenedAction } from "./offer.actions";

/** Tells the host once that somebody looked: from the browser, so that a link preview does not count. */
export function Opened({ offer }: { offer: string }) {
  const told = useRef(false);
  useEffect(() => {
    if (told.current) return;
    told.current = true;
    void offerOpenedAction(offer);
  }, [offer]);
  return null;
}
