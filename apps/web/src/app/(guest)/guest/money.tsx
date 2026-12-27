import type React from "react";
import { getLocale, getTranslations } from "next-intl/server";
import type { GuestMoneyView } from "@pms/jobs";
import { dayInText, exactMoney } from "@/lib/format";
import { cn } from "@/components/ui";

function Line({
  label,
  amount,
  className,
  state,
}: {
  label: React.ReactNode;
  amount: string;
  className?: string | undefined;
  state?: string;
}) {
  return (
    <div className={cn("flex justify-between gap-4", className)} data-state={state}>
      <dt>{label}</dt>
      <dd className="text-end font-medium tabular-nums">{amount}</dd>
    </div>
  );
}

/**
 * What the stay costs, what has come in and what is still to come, day by day (spec 10 §10.4d;
 * persona: the guest). The same lines right after booking, on their stay page and where they pay.
 */
export async function PayLines({ money: m }: { money: GuestMoneyView }) {
  const [t, tg, locale] = await Promise.all([
    getTranslations("guest.pay"),
    getTranslations("guest"),
    getLocale(),
  ]);
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  const open = m.owed.lines.filter((l) => l.openMinor > 0);
  return (
    <dl className="flex flex-col gap-2 text-sm" data-testid="pay-lines">
      <Line label={tg("total")} amount={cash(m.billMinor)} className="font-semibold" />
      {m.paidMinor > 0 ? (
        <Line
          label={tg("paid")}
          amount={cash(-m.paidMinor)}
          state="paid"
          className="text-success"
        />
      ) : null}
      {open.map((l) => (
        <Line
          key={l.id}
          state={l.state}
          label={
            l.state === "late"
              ? t("dueSince", { date: dayInText(l.dueOn, locale) })
              : l.state === "due"
                ? t("dueToday")
                : m.card
                  ? t("fromCard", { date: dayInText(l.dueOn, locale), card: m.card.label })
                  : dayInText(l.dueOn, locale)
          }
          amount={cash(l.openMinor)}
          className={
            l.state === "late" ? "text-danger" : l.state === "due" ? "font-semibold" : "text-muted"
          }
        />
      ))}
      {m.owed.onArrivalMinor > 0 ? (
        <Line
          label={t("onArrival")}
          amount={cash(m.owed.onArrivalMinor)}
          state="arrival"
          className="text-muted"
        />
      ) : null}
      {m.balance.kind === "back" ? (
        <Line label={t("comesBack")} amount={cash(m.balance.backMinor)} state="back" />
      ) : null}
    </dl>
  );
}
