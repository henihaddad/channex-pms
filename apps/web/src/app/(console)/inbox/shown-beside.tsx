"use client";

import { useEffect } from "react";

/**
 * The inbox opened without a conversation shows the first one beside the list. Where both fit on
 * the screen, the address says so too: a reply then leaves this conversation in place, instead of
 * the next one that waits.
 */
export function ShownBeside({ href }: { href: string }) {
  useEffect(() => {
    if (!window.matchMedia("(min-width: 64rem)").matches) return;
    // after the router has taken over the history, or it would not hear of the new address
    const later = setTimeout(() => window.history.replaceState(null, "", href), 0);
    return () => clearTimeout(later);
  }, [href]);
  return null;
}
