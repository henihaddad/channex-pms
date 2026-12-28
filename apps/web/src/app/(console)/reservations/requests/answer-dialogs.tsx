"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Money } from "@pms/core";
import { Alert, Button, Dialog, Input, Label, Select, TextareaField } from "@/components/ui";
import { currencySign, exactMoney } from "@/lib/format";
import type { DeclineReason } from "@/server/requests";

const REASONS: readonly DeclineReason[] = [
  "dates_not_available",
  "not_a_good_fit",
  "waiting_for_better_reservation",
  "not_comfortable",
];

interface Asking {
  busy: boolean;
  /** Why the answer was not taken; the dialog stays open with what was filled in. */
  error: string | null;
  onClose: () => void;
}

function Foot({
  busy,
  onClose,
  children,
}: {
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useTranslations("perPlace");
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" onClick={onClose} disabled={busy}>
        {t("cancel")}
      </Button>
      {children}
    </div>
  );
}

/** The nights are taken: accepting would put two guests in one place, so it is asked once more. */
export function AcceptTwice({
  by,
  busy,
  error,
  onClose,
  onAccept,
}: Asking & { by: string | null; onAccept: () => void }) {
  const t = useTranslations("requests.twice");
  return (
    <Dialog open onClose={onClose} title={t("title")} testId="request-twice">
      <div className="flex flex-col gap-4">
        <p className="text-sm">{by ? t("by", { guest: by }) : t("lead")}</p>
        {error ? <Alert>{error}</Alert> : null}
        <Foot busy={busy} onClose={onClose}>
          <Button
            variant="danger"
            disabled={busy}
            onClick={onAccept}
            data-testid="request-twice-do"
          >
            {t("do")}
          </Button>
        </Foot>
      </div>
    </Dialog>
  );
}

export function DeclineDialog({
  guest,
  free,
  busy,
  error,
  onClose,
  onDecline,
}: Asking & {
  guest: string;
  /** Free nights are not "not available": the first choice follows the calendar. */
  free: boolean;
  onDecline: (reason: DeclineReason, message: string) => void;
}) {
  const t = useTranslations("requests.no");
  const [reason, setReason] = useState<DeclineReason>(
    free ? "not_a_good_fit" : "dates_not_available",
  );
  return (
    <Dialog open onClose={onClose} title={t("title", { guest })} testId="request-no">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const words = new FormData(e.currentTarget).get("message");
          onDecline(reason, typeof words === "string" ? words.trim() : "");
        }}
      >
        <Select
          label={t("reason")}
          value={reason}
          onChange={(v) => setReason(v as DeclineReason)}
          testId="request-reason"
          {...(reason === "dates_not_available" ? { description: t("closes") } : {})}
        >
          {REASONS.map((k) => (
            <option key={k} value={k}>
              {t(`reasons.${k}`)}
            </option>
          ))}
        </Select>
        <TextareaField name="message" label={t("message")} rows={3} maxLength={2000} />
        {error ? <Alert>{error}</Alert> : null}
        <Foot busy={busy} onClose={onClose}>
          <Button type="submit" variant="danger" disabled={busy} data-testid="request-decline-do">
            {t("do")}
          </Button>
        </Foot>
      </form>
    </Dialog>
  );
}

export function OfferDialog({
  guest,
  currency,
  nights,
  fromMinor,
  busy,
  error,
  onClose,
  onOffer,
}: Asking & {
  guest: string;
  currency: string;
  nights: number;
  /** What the stay is worth as asked for: where the host starts from. */
  fromMinor: number | null;
  onOffer: (total: number) => void;
}) {
  const t = useTranslations("requests");
  const locale = useLocale();
  const unit = 10 ** Money.exponent(currency);
  const [text, setText] = useState(fromMinor === null ? "" : String(Math.round(fromMinor / unit)));
  const [wrong, setWrong] = useState(false);
  const total = /^\d{1,9}$/.test(text.trim()) ? Number(text) : 0;
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("make.title", { guest })}
      description={t("make.lead")}
      testId="request-make"
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setWrong(total === 0);
          if (total > 0) onOffer(total);
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="offer-total">
            {t("make.total", { currency: currencySign(currency, locale) })}
          </Label>
          <Input
            id="offer-total"
            inputMode="numeric"
            dir="ltr"
            autoComplete="off"
            className="max-w-40"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={wrong && total === 0}
            aria-describedby="offer-hint"
          />
          <p id="offer-hint" className="text-sm text-muted" aria-live="polite">
            {total > 0 && nights > 1
              ? t("aNight", {
                  amount: exactMoney(Math.round((total * unit) / nights), currency, locale),
                })
              : t("make.whole")}
          </p>
        </div>
        {error ? <Alert>{error}</Alert> : null}
        <Foot busy={busy} onClose={onClose}>
          <Button type="submit" disabled={busy} data-testid="request-offer-do">
            {t("make.do")}
          </Button>
        </Foot>
      </form>
    </Dialog>
  );
}
