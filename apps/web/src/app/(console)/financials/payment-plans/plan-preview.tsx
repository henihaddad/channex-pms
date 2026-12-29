"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { atTheDoor, LocalDate, Money, planDeposit, quotePayment } from "@pms/core";
import { latinDigits, parsePrice } from "@/components/calendar-price";
import { Amount } from "@/components/editor-parts";
import { cn } from "@/components/ui/cn";
import { minorToDecimal } from "@/lib/amounts";
import { day, exactMoney } from "@/lib/format";
import { paymentSentences, type SayBook } from "@/lib/payment-sentences";
import type { PlanFields } from "./plan-draft";

/** With a link that takes a card, with the host's own words, or not at all. */
export type Asks = "link" | "words" | null;

interface Event {
  on: string;
  title?: string;
  lines: Array<{ text: string; hint?: string }>;
}

/** A whole number from 0 to `max`, or what stood there before. */
function whole(typed: string, max: number, fallback: number): number {
  const s = latinDigits(typed).trim();
  return /^\d{1,4}$/.test(s) ? Math.min(max, Number(s)) : fallback;
}

/**
 * What a plan does to one stay, day by day, and the words its guest reads before booking. The
 * amounts and the sentences come from the code the checkout runs (`quotePayment`,
 * `paymentSentences`), so the example cannot promise something else.
 */
export function PlanPreview({
  plan,
  currency,
  usual,
  today,
  cards,
  asks,
}: {
  /** Null while a field does not read. */
  plan: PlanFields | null;
  currency: string;
  /** Without a price where nobody has booked in this currency yet. */
  usual: { totalMinor: number | null; nights: number; leadDays: number };
  today: string;
  cards: { online: boolean; keeps: boolean; holds: boolean; redirect: boolean };
  /** How whoever leaves no card is asked on the day, without anybody pressing a button. */
  asks: Asks;
}) {
  const t = useTranslations("paymentPlans.preview");
  const sayBook = useTranslations("book") as unknown as SayBook;
  const locale = useLocale();
  const start = usual.totalMinor ?? Money.fromUnits(1000, currency).minor;
  // empty until somebody types: then the example follows the listings' currency
  const [price, setPrice] = useState<string | null>(null);
  const [lead, setLead] = useState(String(usual.leadDays));
  const [nights, setNights] = useState(String(usual.nights));

  const totalMinor = (price === null ? start : parsePrice(price, currency)) || start;
  const arrivalDay = LocalDate.parse(today).plusDays(whole(lead, 700, usual.leadDays));
  const arrival = arrivalDay.toString();
  const departure = arrivalDay.plusDays(Math.max(1, whole(nights, 365, usual.nights))).toString();
  const cash = (minor: number) => exactMoney(minor, currency, locale);
  const pays = (minor: number, hint: string | null) => ({
    text: t("pays", { amount: cash(minor) }),
    ...(hint ? { hint } : {}),
  });

  const booked = (bookedOn: string) =>
    quotePayment({
      // the parts have no ids of their own yet, and nobody sees the ones they get here
      plan: plan && { ...plan, parts: plan.parts.map((p, i) => ({ ...p, id: String(i) })) },
      guarantee: { kind: "pay_at_property" },
      totalMinor,
      currency,
      arrival,
      bookedOn,
      canCharge: cards.online,
    });
  const example = (() => {
    if (!plan) return null;
    const q = booked(today);
    const kept = q.keepCard && cards.keeps;
    const asked = asks && t(asks === "link" ? "byLink" : "byHand");
    const now = q.dueNowMinor + q.byHandMinor;
    const stay = { arrival, departure, today };
    const deposit =
      q.deposit && planDeposit({ ...stay, terms: q.deposit, canHold: cards.holds, keptCard: kept });
    const amount = cash(q.deposit?.amountMinor ?? 0);
    const events: Event[] = [
      {
        on: today,
        title: t("books"),
        lines: [now > 0 ? pays(now, q.byHandMinor > 0 ? asked : null) : { text: t("nothing") }],
      },
      ...q.later.map((l) => ({
        on: l.dueOn,
        lines: [pays(l.amountMinor, kept ? t("byCard") : asked)],
      })),
      ...(deposit && cards.online
        ? [
            {
              on: deposit.open ? today : deposit.opensOn,
              lines: [
                {
                  text: t(`deposit.${deposit.how}`, { amount }),
                  // from the card they left, nobody is asked for anything
                  ...(asked && !kept ? { hint: asked } : {}),
                },
              ],
            },
          ]
        : []),
      {
        on: arrival,
        title: t("arrives"),
        lines: [
          ...(q.onSiteMinor > 0 ? [pays(q.onSiteMinor, t("atDoor"))] : []),
          ...(deposit && !cards.online ? [{ text: t("deposit.hand", { amount }) }] : []),
        ],
      },
      { on: departure, title: t("leaves"), lines: [] },
      ...(deposit
        ? [
            {
              on: deposit.returnOn,
              lines: [
                cards.online
                  ? { text: t("back.self"), hint: t("back.selfHint") }
                  : { text: t("back.hand") },
              ],
            },
          ]
        : []),
    ];
    // two things on one day are one entry, in the order they happen
    const byDay = new Map<string, Event>();
    for (const e of [...events].sort((a, b) => a.on.localeCompare(b.on))) {
      const same = byDay.get(e.on);
      if (!same) byDay.set(e.on, { ...e, lines: [...e.lines] });
      else {
        same.lines.push(...e.lines);
        same.title = [same.title, e.title].filter(Boolean).join(" · ");
      }
    }
    // whoever books after a day of the plan has passed pays that part at once
    const late = [
      ...new Set(
        plan.parts.flatMap((p) =>
          p.trigger === "before_arrival" && !atTheDoor(p) ? [p.offsetDays] : [],
        ),
      ),
    ]
      .sort((a, b) => b - a)
      .map((n) => {
        const then = booked(arrivalDay.minusDays(n).toString());
        return { n, minor: then.dueNowMinor + then.byHandMinor };
      })
      .filter((x) => x.minor > now);
    return {
      events: [...byDay.values()],
      late,
      sentences: paymentSentences({
        quote: { ...q, currency, totalMinor },
        stay,
        cards: { online: cards.online, kept, redirect: cards.redirect, holds: cards.holds },
        say: sayBook,
        locale,
      }),
    };
  })();

  return (
    <section
      aria-labelledby="preview-title"
      data-testid="plan-preview"
      className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-5 lg:sticky lg:top-6"
    >
      <h2 id="preview-title" className="font-sans text-base font-bold">
        {t("title")}
      </h2>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <Amount
          before={t("price")}
          after={currency}
          label={t("priceLabel")}
          value={price ?? minorToDecimal(start, currency)}
          onChange={setPrice}
          decimal
          wide
          testId="example-price"
        />
        <Amount
          after={t("leadUnit")}
          label={t("leadLabel")}
          value={lead}
          onChange={setLead}
          testId="example-lead"
        />
        <Amount
          after={t("nightsUnit")}
          label={t("nightsLabel")}
          value={nights}
          onChange={setNights}
          testId="example-nights"
        />
      </div>
      {!example ? (
        <p className="py-8 text-sm text-muted">{t("fix")}</p>
      ) : (
        <>
          <ol className="flex flex-col" data-testid="example-days">
            {example.events.map((e, i) => (
              <Moment
                key={e.on}
                on={day(e.on, locale)}
                title={e.title}
                last={i === example.events.length - 1}
                quiet={e.lines.length === 0}
              >
                {e.lines.map((l) => (
                  <p key={l.text} className="text-sm">
                    <span className="font-semibold">{l.text}</span>
                    {l.hint ? <span className="text-muted"> · {l.hint}</span> : null}
                  </p>
                ))}
              </Moment>
            ))}
          </ol>
          {example.late.length > 0 ? (
            <ul className="flex flex-col gap-1 rounded-control bg-default px-3.5 py-2.5 text-[13px]">
              {example.late.map(({ n, minor }) => (
                <li key={n}>{t("late", { n, amount: cash(minor) })}</li>
              ))}
            </ul>
          ) : null}
          <div className="border-t border-border pt-4">
            <h3 className="font-sans text-xs font-semibold text-muted">{t("reads")}</h3>
            <div
              className="mt-2 flex flex-col gap-2 border-s-2 border-border ps-3.5 text-[13px] text-foreground"
              data-testid="example-sentences"
            >
              {example.sentences.map((s) => (
                <p key={s}>{s}</p>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/** One day on the line: what the guest does, or what happens to their money. */
function Moment({
  on,
  title,
  last,
  quiet,
  children,
}: {
  on: string;
  title: string | undefined;
  last: boolean;
  /** Nothing is paid that day. */
  quiet: boolean;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
      <span className="flex flex-col items-center" aria-hidden="true">
        <span
          className={cn(
            "mt-1.5 size-2.5 shrink-0 rounded-full border-2",
            quiet ? "border-border-control bg-surface" : "border-accent bg-accent",
          )}
        />
        {last ? null : <span className="w-px flex-1 bg-border" />}
      </span>
      <div className={cn("min-w-0", last ? "pb-0" : "pb-4")}>
        <p className="text-xs text-muted">
          {on}
          {title ? <span className="font-semibold text-foreground"> · {title}</span> : null}
        </p>
        {children}
      </div>
    </li>
  );
}
