"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Button } from "@/components/ui";

/**
 * Adding a card on the processor's own page (Whop, ADR-0014): the card number is typed there and
 * never reaches OTAbridge. The button asks the server for the page and goes; the page sends the
 * host back to `?card=saved`, where `SaveHostedCard` records the card that was saved.
 */
export function HostedCardButton({
  label,
  busyLabel,
  errorLabel,
}: {
  label: string;
  busyLabel: string;
  errorLabel: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/billing/card-setup", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as {
        redirectUrl?: string;
        detail?: string;
      };
      if (!res.ok || !body.redirectUrl) throw new Error(body.detail ?? errorLabel);
      window.location.assign(body.redirectUrl);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : errorLabel);
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        onClick={() => void go()}
        disabled={busy}
        aria-busy={busy || undefined}
        data-testid="add-card-hosted"
      >
        {busy ? busyLabel : label}
      </Button>
      {error ? <Alert>{error}</Alert> : null}
    </div>
  );
}

/** Back from the processor's page: submit the save once, by itself. */
export function SaveHostedCard({ formId }: { formId: string }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
  }, [formId]);
  return null;
}
