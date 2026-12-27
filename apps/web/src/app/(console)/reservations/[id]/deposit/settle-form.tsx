"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { DepositHow } from "@pms/core";
import { parsePrice } from "@/components/calendar-price";
import { Field, LinkButton, SubmitButton } from "@/components/ui";
import { exactMoney } from "@/lib/format";
import { settleDepositAction } from "../money.actions";
import { Effects, MoneyOutForm, Way } from "../money-out";

/**
 * What becomes of a damage deposit (spec 08 §8.9b; persona: front office): all of it back, or what
 * the damage costs kept. The bank only ever hears one answer, so the page says it in full first.
 */
export function SettleForm({
  stay,
  name,
  currency,
  deposit,
}: {
  stay: { bookingId: string; propertyId: string };
  name: string;
  currency: string;
  /** Null once it has been settled, or was never left. */
  deposit: { amountMinor: number; how: DepositHow } | null;
}) {
  const t = useTranslations("reservations.money");
  const locale = useLocale();
  const cash = (minor: number) => exactMoney(minor, currency, locale);
  const { amountMinor, how } = deposit ?? { amountMinor: 0, how: "cash" };
  const [keep, setKeep] = useState<"none" | "some">("none");
  const [damage, setDamage] = useState("");
  const damageMinor = keep === "some" ? (parsePrice(damage, currency) ?? 0) : 0;
  const kept = Math.min(damageMinor, amountMinor);
  const back = amountMinor - kept;
  /** Something is to be kept, and nobody has said how much: there is nothing to announce yet. */
  const open = keep === "some" && kept <= 0;
  const goesBack =
    how === "hold" ? "settle.letGo" : how === "charge" ? "settle.toCard" : "settle.byHand";
  return (
    <MoneyOutForm
      action={settleDepositAction}
      stay={stay}
      nothing={deposit ? null : t("settle.gone")}
    >
      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-2 text-sm font-semibold">{t("settle.question")}</legend>
        <Way
          name="keep"
          value="none"
          checked={keep === "none"}
          onChoose={() => setKeep("none")}
          title={t("settle.all")}
          testId="deposit-return"
        />
        <Way
          name="keep"
          value="some"
          checked={keep === "some"}
          onChoose={() => setKeep("some")}
          title={t("settle.some")}
          hint={t("settle.someHint")}
          testId="deposit-keep"
        >
          <Field
            label={t("settle.damage", { currency })}
            name="damage"
            inputMode="decimal"
            autoComplete="off"
            className="sm:w-60"
            value={damage}
            onChange={setDamage}
            testId="deposit-damage"
          />
          <Field
            label={t("settle.what")}
            name="reason"
            maxLength={200}
            description={t("give.reasonHint", { name })}
            testId="deposit-reason"
          />
        </Way>
      </fieldset>
      <Effects
        testId="deposit-effects"
        lines={[
          ...(kept > 0 ? [t("settle.kept", { amount: cash(kept) })] : []),
          ...(back > 0 && !open ? [t(goesBack, { amount: cash(back) })] : []),
          ...(damageMinor > amountMinor
            ? [t("settle.more", { amount: cash(damageMinor - amountMinor) })]
            : []),
        ]}
      />
      <div className="flex flex-wrap gap-2">
        <SubmitButton pendingLabel={t("settle.saving")} testId="settle-submit">
          {open
            ? t("settle.submitOpen")
            : kept > 0
              ? t("settle.submitSome", { amount: cash(kept) })
              : t("settle.submitAll", { amount: cash(amountMinor) })}
        </SubmitButton>
        <LinkButton href={`/reservations/${stay.bookingId}#money`}>{t("give.home")}</LinkButton>
      </div>
    </MoneyOutForm>
  );
}
