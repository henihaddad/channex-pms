import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui";
import { dayInText, exactMoney } from "@/lib/format";
import { handWay, leftToGiveBack } from "../money-words";
import { MoneyOutPage } from "../money-out-page";
import { GiveBackForm } from "./give-back-form";

export async function generateMetadata() {
  const t = await getTranslations("reservations.money");
  return { title: t("back") };
}

/** Give money back (spec 08 §8.9; persona: front office, bookkeeper). */
export default async function GiveBackPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t] = await Promise.all([params, getTranslations("reservations.money")]);
  return (
    <MoneyOutPage bookingId={id} page="give-back" title="give.title" crumb="back">
      {({ money: m, propertyId, name, locale }) => (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <Card>
            <GiveBackForm
              stay={{ bookingId: id, propertyId }}
              name={name}
              currency={m.currency}
              billMinor={m.billMinor}
              overMinor={leftToGiveBack(m)}
              cardMinor={m.back.cardMinor}
              handMinor={m.back.handMinor}
              handWay={handWay(m.back.from.find((p) => !p.toCard)?.method)}
            />
          </Card>
          {m.back.from.length > 0 ? (
            <Card title={t("give.paid")}>
              <ul className="flex flex-col text-sm">
                {m.back.from.map((p) => (
                  <li
                    key={p.id}
                    className="flex justify-between gap-4 border-b border-border/70 py-2.5 last:border-b-0"
                  >
                    <span>
                      {t("give.came", {
                        method: t(`list.method.${p.method}`),
                        date: dayInText(p.on, locale),
                      })}
                      <span className="block text-xs text-muted">
                        {t(p.toCard ? "give.itself" : "give.yourself")}
                      </span>
                    </span>
                    <span className="tabular-nums">
                      {exactMoney(p.leftMinor, m.currency, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      )}
    </MoneyOutPage>
  );
}
