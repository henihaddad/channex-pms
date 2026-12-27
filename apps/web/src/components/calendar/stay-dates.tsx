"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { agreeStayChange } from "@pms/core";
import { Alert, Button, Checkbox, FieldError, Input, Segmented } from "@/components/ui";
import { parsePrice, priceInput } from "@/components/calendar-price";
import { channelName } from "@/lib/channels";
import { exactMoney, money, stay as stayRange } from "@/lib/format";
import { changeStayAction, quoteStayAction } from "@/app/(console)/calendar/rooms.actions";
import type { StayQuote, StayUndo } from "@/server/stays";
import { PaymentPlan, PriceNotes, PriceTable } from "./stay-dates-price";

export interface DatesChanged {
  undo: StayUndo;
  /** "Ana Silva now stays 12–15 Mar." */
  message: string;
  waiting: boolean;
}
type PriceChoice = "new" | "keep" | "other";

/**
 * Other dates for a stay sold here (spec 08 §8.4): what they cost next to what the guest agreed,
 * fees and taxes included, how that is paid, the rules they break and what happens to the room,
 * before anything is saved. Opened by a drag on the calendar, by "Change dates" on the stay's
 * card, and on the reservation itself.
 */
export function StayDates({
  propertyId,
  bookingRoomId,
  now,
  proposed,
  onDone,
  onCancel,
}: {
  propertyId: string;
  bookingRoomId: string;
  now: { from: string; to: string };
  /** The dates (and room) a drag ended on. */
  proposed?: { from: string; to: string; unitId?: string | undefined };
  onDone: (r: DatesChanged) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("stays");
  const locale = useLocale();
  const [from, setFrom] = useState(proposed?.from ?? now.from);
  const [to, setTo] = useState(proposed?.to ?? now.to);
  const [answer, setAnswer] = useState<{ key: string; quote: StayQuote | null } | null>(null);
  const [choice, setChoice] = useState<PriceChoice>("new");
  const [other, setOther] = useState("");
  const [tell, setTell] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const asked = useRef("");
  const unitId = proposed?.unitId;
  const key = `${from}|${to}|${unitId ?? ""}`;
  const changed = from !== now.from || to !== now.to;
  const inOrder = from !== "" && to !== "" && from < to;

  useEffect(() => {
    if (!changed || !inOrder) return;
    asked.current = key;
    // a date typed digit by digit asks once, when it is complete
    const timer = setTimeout(() => {
      quoteStayAction({ propertyId, bookingRoomId, from, to, unitId })
        .then((quote) => {
          if (asked.current === key) setAnswer({ key, quote });
        })
        .catch(() => {
          if (asked.current === key) setAnswer({ key, quote: null });
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [changed, inOrder, key, propertyId, bookingRoomId, from, to, unitId]);

  const quote = answer?.key === key ? answer.quote : undefined;
  const offer = quote?.ok ? quote : null;
  const wasMinor = offer?.price.before.totalMinor ?? 0;
  const typed = offer ? parsePrice(other, offer.currency) : null;
  const wanted = choice === "keep" ? wasMinor : typed;
  // the same rule the save applies, so the parts and the payments follow while the host types
  const price = !offer
    ? null
    : choice === "new"
      ? offer.price
      : wanted === null
        ? null
        : agreeStayChange(offer.basis.price, wanted);
  const total = price?.after.totalMinor ?? null;
  const cur = (minor: number) => money(minor, offer?.currency ?? "", locale);
  const least = offer ? exactMoney(offer.price.leastMinor, offer.currency, locale) : "";
  const canTell = offer?.basis.canTell ?? false;
  const guest = offer?.guest || t("guest");

  const typeOther = (minor: number, currency: string) => {
    setChoice("other");
    setOther(priceInput(minor, currency, locale));
  };

  const save = async () => {
    if (!offer || total === null) return;
    setSaving(true);
    setFailed(false);
    const r = await changeStayAction({
      propertyId,
      bookingRoomId,
      from,
      to,
      unitId,
      totalMinor: choice === "new" ? offer.price.after.totalMinor : wanted,
      tell: tell && canTell,
    }).catch(() => null);
    setSaving(false);
    if (!r) setFailed(true);
    else if (!r.ok) setAnswer({ key, quote: r.quote });
    else
      onDone({
        undo: r.undo,
        waiting: r.waiting,
        message: t("dates.done", { guest, range: stayRange(from, to, locale) }),
      });
  };

  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="stay-dates">
      <div className="grid grid-cols-2 gap-3">
        {(
          [
            ["checkIn", from, setFrom, undefined],
            ["checkOut", to, setTo, from],
          ] as const
        ).map(([name, value, set, min]) => (
          <label key={name} className="flex flex-col gap-1.5 font-semibold">
            {t(`dates.${name}`)}
            <Input
              type="date"
              value={value}
              min={min}
              onChange={(e) => set(e.target.value)}
              data-testid={`stay-${name}`}
              className="tabular-nums"
            />
          </label>
        ))}
      </div>

      {!inOrder ? (
        <p role="alert" className="text-danger">
          {t("dates.order")}
        </p>
      ) : !changed ? (
        <p className="text-muted">{t("dates.pick")}</p>
      ) : quote === undefined ? (
        <p role="status" className="text-muted">
          {t("dates.checking")}
        </p>
      ) : quote === null ? (
        <Alert>{t("failed")}</Alert>
      ) : !quote.ok ? (
        <Alert data-testid="stay-dates-refused">
          {t(`dates.refused.${quote.why}`, {
            channel: channelName(quote.channel),
            amount: quote.words[0] ?? "",
          })}
          {quote.words.length > 0 && quote.why !== "least" ? (
            <ul className="mt-1 list-disc ps-4">
              {quote.words.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : (
        <>
          <PriceTable quote={quote} price={price} />
          <PriceNotes quote={quote} onFresh={(minor) => typeOther(minor, quote.currency)} />

          <div className="flex flex-col gap-2.5">
            <Segmented<PriceChoice>
              label={t("dates.priceLabel")}
              value={choice}
              onChange={(v) => {
                if (v === "other") typeOther(total ?? quote.price.after.totalMinor, quote.currency);
                else setChoice(v);
              }}
              options={[
                {
                  value: "new",
                  label: `${t("dates.newPrice")} ${cur(quote.price.after.totalMinor)}`,
                },
                {
                  value: "keep",
                  label: `${t("dates.keepPrice")} ${cur(wasMinor)}`,
                  disabled: wasMinor < quote.price.leastMinor,
                },
                { value: "other", label: t("dates.otherPrice") },
              ]}
              size="sm"
              testId="stay-price"
            />
            {choice === "other" ? (
              <label className="flex flex-col gap-1.5 font-semibold">
                {t("dates.totalField", { currency: quote.currency })}
                <Input
                  inputMode="decimal"
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  aria-invalid={price === null || undefined}
                  aria-describedby="stay-total-hint"
                  data-testid="stay-total"
                />
                {price === null ? (
                  <FieldError id="stay-total-hint">
                    {typed === null ? t("dates.amount") : t("dates.least", { amount: least })}
                  </FieldError>
                ) : (
                  <span id="stay-total-hint" className="text-xs font-normal text-muted">
                    {t("dates.inside")}
                  </span>
                )}
              </label>
            ) : null}
            {total !== null ? (
              <p className="font-semibold" data-testid="stay-difference">
                {total === wasMinor
                  ? t("dates.same")
                  : t(total > wasMinor ? "dates.more" : "dates.less", {
                      amount: exactMoney(Math.abs(total - wasMinor), quote.currency, locale),
                    })}
              </p>
            ) : null}
          </div>

          {total !== null ? <PaymentPlan quote={quote} totalMinor={total} /> : null}

          {quote.room && quote.room.before !== quote.room.after ? (
            <p data-testid="stay-new-room">
              {quote.room.after === null
                ? t("dates.noRoom", { before: quote.room.before ?? "" })
                : unitId !== undefined || quote.room.before === null
                  ? t("dates.toRoom", { after: quote.room.after })
                  : t("dates.newRoom", { before: quote.room.before, after: quote.room.after })}
            </p>
          ) : null}
          {quote.warnings.length > 0 ? (
            <div className="rounded-xl bg-warning-soft px-3 py-2.5 text-warning-soft-foreground">
              <p>{t("dates.rules")}</p>
              <ul className="mt-1 list-disc ps-4">
                {quote.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {canTell ? (
            <Checkbox checked={tell} onChange={setTell} testId="stay-tell">
              {t("dates.tell", { guest })}
            </Checkbox>
          ) : null}
        </>
      )}

      {failed ? <Alert>{t("failed")}</Alert> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel}>
            {t("cancel")}
          </Button>
        ) : null}
        <Button
          variant="primary"
          disabled={!offer || total === null || saving}
          onClick={() => void save()}
          data-testid="stay-dates-save"
        >
          {saving
            ? t("dates.saving")
            : total !== null
              ? t("dates.confirm", { total: cur(total) })
              : t("changeDates")}
        </Button>
      </div>
    </div>
  );
}
