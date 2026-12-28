"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { discountIn, parseAmount } from "@pms/core";
import { priceInput } from "@/components/calendar-price";
import { Button, Field, LinkButton, Segments, SubmitButton } from "@/components/ui";
import { capital, exactMoney } from "@/lib/format";
import { giveBackAction } from "../money.actions";
import { Effects, MoneyOutForm, Way } from "../money-out";

/**
 * Give money back (spec 08 §8.9; persona: front office, bookkeeper). How much, why, and what it does
 * to the price; under it, in words, what the card processor does and what somebody here has to do.
 */
export function GiveBackForm({
  stay,
  name,
  currency,
  billMinor,
  overMinor,
  cardMinor,
  handMinor,
  handWay,
}: {
  stay: { bookingId: string; propertyId: string };
  name: string;
  currency: string;
  billMinor: number;
  /** What was paid beyond the bill: theirs to have back, without the price moving. */
  overMinor: number;
  cardMinor: number;
  handMinor: number;
  /** How the part for somebody's own hands came in: it most likely goes back the same way. */
  handWay: "cash" | "bank_transfer" | "card";
}) {
  const t = useTranslations("reservations.money");
  const locale = useLocale();
  const most = cardMinor + handMinor;
  const cash = (minor: number) => exactMoney(minor, currency, locale);
  const input = (minor: number) => priceInput(minor, currency, locale);
  const [amount, setAmount] = useState(overMinor > 0 ? input(Math.min(overMinor, most)) : "");
  const [price, setPrice] = useState<"lower" | "same">("lower");

  const typed = parseAmount(amount, currency);
  const minor = typed !== null && typed > 0 && typed <= most ? typed : 0;
  const card = Math.min(minor, cardMinor);
  const hand = minor - card;
  const discount = discountIn(minor, overMinor);
  /** Their own money goes back without a reason; anything else needs one. */
  const theirs = overMinor > 0 && discount === 0;
  const quick = [
    ...(overMinor > 0 && overMinor < most
      ? [{ minor: overMinor, text: t("give.quickBack", { amount: cash(overMinor) }) }]
      : []),
    { minor: most, text: t("give.quickAll", { amount: cash(most) }) },
  ];
  return (
    <MoneyOutForm
      action={giveBackAction}
      stay={stay}
      nothing={most === 0 ? t("give.nothing", { name }) : null}
    >
      <div className="flex flex-col gap-2">
        <Field
          label={t("amount", { currency })}
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          className="sm:w-60"
          value={amount}
          onChange={setAmount}
          testId="give-back-amount"
          error={
            typed !== null && typed > most
              ? t("give.most", { amount: cash(most), name })
              : undefined
          }
        />
        <div className="flex flex-wrap gap-2">
          {quick.map((q) => (
            <Button
              key={q.minor}
              variant="outline"
              size="sm"
              aria-pressed={minor === q.minor}
              onClick={() => setAmount(input(q.minor))}
            >
              {q.text}
            </Button>
          ))}
        </div>
      </div>
      <Field
        label={t("give.reason")}
        name="reason"
        maxLength={200}
        required={!theirs}
        description={
          theirs ? t("give.reasonFree") : capital(t("give.reasonHint", { name }), locale)
        }
        testId="give-back-reason"
      />
      {discount > 0 ? (
        <fieldset className="flex flex-col gap-2.5">
          <legend className="mb-2 text-sm font-semibold">{t("give.price")}</legend>
          <Way
            name="price"
            value="lower"
            checked={price === "lower"}
            onChoose={() => setPrice("lower")}
            title={t("give.lower")}
            hint={t("give.lowerHint", { amount: cash(billMinor - discount) })}
          />
          <Way
            name="price"
            value="same"
            checked={price === "same"}
            onChoose={() => setPrice("same")}
            title={t("give.same")}
            hint={t("give.sameHint")}
          />
        </fieldset>
      ) : null}
      {hand > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">{t("give.how")}</p>
          <Segments
            name="how"
            label={t("give.how")}
            defaultValue={handWay}
            options={[
              { value: "cash", label: t("byCash") },
              { value: "bank_transfer", label: t("byTransfer") },
              { value: "card", label: t("byTerminal") },
            ]}
          />
        </div>
      ) : null}
      <Effects
        testId="give-back-effects"
        lines={[
          ...(card > 0 ? [t("give.toCard", { amount: cash(card) })] : []),
          ...(hand > 0 ? [t("give.byHand", { amount: cash(hand) })] : []),
        ]}
      />
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingLabel={t("give.sending")} testId="give-back-submit">
          {minor > 0 ? t("give.submit", { amount: cash(minor) }) : t("back")}
        </SubmitButton>
        <LinkButton href={`/reservations/${stay.bookingId}#money`}>{t("give.home")}</LinkButton>
      </div>
    </MoneyOutForm>
  );
}
