"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";

/**
 * Back from entering the password again (spec 02 §2.6). The action that asked for it did not run,
 * and a page that looks as before lets somebody believe that it did: a refund, a payout. So the
 * page says what is left to do, until the next button is pressed.
 */
export function ConfirmedNotice({ text }: { text: string }) {
  const confirmed = useSearchParams().get("confirmed") === "1";
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!confirmed) return;
    const done = () => setPressed(true);
    document.addEventListener("submit", done, { once: true });
    return () => document.removeEventListener("submit", done);
  }, [confirmed]);
  if (!confirmed || pressed) return null;
  return (
    <Alert tone="info" className="mb-4" data-testid="confirmed-notice">
      {text}
    </Alert>
  );
}
