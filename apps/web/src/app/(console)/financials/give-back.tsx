"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { SeeToIt } from "@/components/money-back";
import { Button, Card } from "@/components/ui";
import { exactMoney } from "@/lib/format";
import { whyNotBack } from "@/lib/refund-words";
import type { GiveBackRow } from "@/server/booking-money";
import { useMoneyHands } from "../reservations/[id]/money-parts";
import { WaitingRow } from "./waiting-row";

/** Lines before somebody asks to see them all. */
const SHOWN = 5;

/**
 * Money guests have to come from here (spec 11 §11.5b; persona: bookkeeper, host). What did not reach
 * a card is seen to on the spot, because not all of it belongs to a reservation. The rest is given
 * back where the payments of the stay are.
 */
export function GiveBack({ rows }: { rows: GiveBackRow[] }) {
  const t = useTranslations("financials.giveBack");
  const say = useTranslations("alertsPage.text.refund_refused");
  const locale = useLocale();
  const hands = useMoneyHands({ bookingId: "", propertyId: "", currency: "" });
  const [all, setAll] = useState(false);
  const about = ({ why, stuck, bookingId }: GiveBackRow): string => {
    if (!stuck) return t(why === "deposit" ? "inHand" : "tooMuch");
    return t(`stuck.${stuck.what === "payment" && bookingId ? "twice" : stuck.what}`);
  };
  return (
    <>
      {rows.length > 0 ? (
        <Card
          id="give-back"
          title={t("title")}
          description={t("hint")}
          className="scroll-mt-6"
          data-testid="money-to-give-back"
        >
          <ul className="flex flex-col">
            {(all ? rows : rows.slice(0, SHOWN)).map((r) => (
              <WaitingRow
                key={r.stuck?.id ?? `${r.why}:${r.bookingId}`}
                who={r.guest ?? r.propertyTitle}
                what={r.guest ? `${r.propertyTitle} · ${about(r)}` : about(r)}
                next={
                  r.stuck
                    ? { text: whyNotBack(say, r.stuck.why, r.stuck.again), turn: !r.stuck.again }
                    : undefined
                }
                amount={exactMoney(r.amountMinor, r.currency, locale)}
                to={r.bookingId && `/reservations/${r.bookingId}`}
              >
                {r.stuck && r.may ? <SeeToIt m={r.stuck} hands={hands} dotted={false} /> : null}
              </WaitingRow>
            ))}
          </ul>
          {rows.length > SHOWN && !all ? (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAll(true)}>
              {t("all", { n: rows.length })}
            </Button>
          ) : null}
        </Card>
      ) : null}
      {hands.around}
    </>
  );
}
