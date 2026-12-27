import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui";
import { dayInText, exactMoney } from "@/lib/format";
import { MoneyOutPage } from "../money-out-page";
import { SettleForm } from "./settle-form";

export async function generateMetadata() {
  const t = await getTranslations("reservations.money");
  return { title: t("deposit.title") };
}

/** Settle a damage deposit (spec 08 §8.9b; persona: front office). */
export default async function DepositPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t] = await Promise.all([params, getTranslations("reservations.money")]);
  return (
    <MoneyOutPage bookingId={id} page="deposit" title="settle.title" crumb="deposit.title">
      {({ money: m, propertyId, name, locale }) => {
        const d = m.deposit;
        const held = d?.state === "held" && d.how ? { ...d, how: d.how } : null;
        return (
          <Card
            {...(held
              ? {
                  title: exactMoney(held.amountMinor, m.currency, locale),
                  description: [
                    t(`deposit.say.${held.how}`),
                    ...(held.how === "cash"
                      ? []
                      : [t("deposit.say.returnOn", { date: dayInText(held.returnOn, locale) })]),
                  ].join(" "),
                }
              : {})}
            className="max-w-2xl"
          >
            <SettleForm
              stay={{ bookingId: id, propertyId }}
              name={name}
              currency={m.currency}
              deposit={held && { amountMinor: held.amountMinor, how: held.how }}
            />
          </Card>
        );
      }}
    </MoneyOutPage>
  );
}
