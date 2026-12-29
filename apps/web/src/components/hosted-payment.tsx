"use client";

import { useEffect } from "react";

/**
 * Whop's hosted checkout (ADR-0014): the guest is sent to pay there. On the way out the page
 * goes by itself; the button is the way back in when the guest returns without having paid.
 */
export function HostedPayment({ url, go, label }: { url: string; go: boolean; label: string }) {
  useEffect(() => {
    if (go) window.location.assign(url);
  }, [go, url]);
  return (
    <a
      href={url}
      className="inline-flex h-12 items-center justify-center rounded-xl bg-accent px-5 text-base font-semibold text-accent-foreground"
      data-testid="continue-to-payment"
    >
      {label}
    </a>
  );
}
