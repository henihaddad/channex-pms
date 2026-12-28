"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui";
import { sendReceipt } from "./send-receipt";

/** Adds the receipt to an expense that was entered without it. */
export function ReceiptButton({ id, propertyId }: { id: string; propertyId: string }) {
  const t = useTranslations("expenses");
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const [sending, start] = useTransition();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="secondary"
        disabled={sending}
        onClick={() => input.current?.click()}
      >
        {sending ? t("sending") : t("receiptAdd")}
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/*,application/pdf"
        className="sr-only"
        tabIndex={-1}
        aria-label={t("receiptAdd")}
        data-testid="receipt-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setFailed(false);
          start(async () => {
            if (await sendReceipt({ id, propertyId }, file)) router.refresh();
            else setFailed(true);
          });
        }}
      />
      {failed ? (
        <span role="alert" className="text-xs text-danger">
          {t("receiptFailed")}
        </span>
      ) : null}
    </span>
  );
}
