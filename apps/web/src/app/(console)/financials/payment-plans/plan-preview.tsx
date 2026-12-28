"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { atTheDoor, LocalDate, Money, planDeposit, quotePayment } from "@pms/core";
import { Amount } from "@/components/editor-parts";
import { cn } from "@/components/ui/cn";
import { day, exactMoney } from "@/lib/format";
import { decimalToMinor, minorToDecimal } from "@/lib/amounts";
import { paymentSentences, type SayBook } from "@/lib/payment-sentences";
import type { PlanFields } from "./plan-draft";

interface Event {
  on: string;
  title?: string;
  lines: Array<{ text: string; hint?: string }>;
  quiet?: boolean;
}

/** A whole number from 0 to `max`, or what stood there before. */
const whole = (s: string, max: number, fallback: number): number =>
  /^\s*\d{1,4}\s*$/.test(s) ? Math.min(max, Number(s)) : fallback;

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
}: {
  /** Null while a field does not read. */
  plan: PlanFields | null;
  currency: string;
  usual: { totalMinor: number | null; nights: number; leadDays: number };
  today: string;
  cards: { online: boolean; keeps: boolean; holds: boolean };
}) {
  const t = useTranslations("paymentPlans.preview");
  const sayBook = useTranslations("book") as unknown as SayBook;
  const locale = useLocale();
  const start = usual.totalMinor ?? 1000 * 10 ** Money.exponent(currency);
  // empty until somebody types: then the example follows the listings' currency
  const [price, setPrice] = useState<string | null>(null);
  const [lead, setLead] = useState(String(usual.leadDays));
  const [nights, setNights] = useState(String(usual.nights));

  const totalMinor = (price === null ? start : decimalToMinor(price, currency)) || start;
  const arrivalDay = LocalDate.parse(today).plusDays(whole(lead, 700, usual.leadDays));
  const arrival = arrivalDay.toString();
  const departure = arrivalDay.plusDays(Math.max(1, whole(nights, 365, usual.nights))).toString();
  const cash = (minor: number) => exactMoney(minor, currency, locale);
  const pays = (minor: number, hint?: string) => ({
    text: t("pays", { amount: cash(minor) }),
    ...(hint ? { hint } : {}),
  });

  const booked = (on: string) =>
    quotePayment({
      plan: plan && { id: "example", ...plan },
      guarantee: { kind: "pay_at_property" },
      totalMinor,
      currency,
      arrival,
      today: on,
      canCharge: cards.online,
      canKeep: cards.keeps,
    });
  const example = (() => {
    if (!plan) return null;
    const q = booked(today);
    const { lines, days } = paymentSentences({
      quote: { ...q, currency, totalMinor },
      stay: { today, arrival, departure },
      cards: { online: cards.online, holds: cards.holds, redirect: false },
      say: sayBook,
      locale,
    });
    const deposit =
      plan.deposit &&
      planDeposit({
        terms: plan.deposit,
        arrival,
        departure,
        today,
        canHold: cards.online && cards.holds,
      });
    const amount = plan.deposit ? cash(plan.deposit.amountMinor) : "";
    const later = !cards.online ? t("byHand") : q.keepCard ? t("byCard") : t("byLink");
    const events: Event[] = [
      {
        on: today,
        title: t("books"),
        lines: [
          days.nowMinor > 0
            ? pays(days.nowMinor, q.byHand ? t("byHand") : undefined)
            : { text: t("nothing") },
        ],
      },
      ...days.later.map((d) => ({ on: d.on, lines: [pays(d.amountMinor, later)] })),
      ...(deposit && cards.online
        ? [
            {
              on: deposit.open ? today : deposit.opensOn,
              lines: [{ text: t(deposit.how === "hold" ? "holds" : "charges", { amount }) }],
            },
          ]
        : []),
      {
        on: arrival,
        title: t("arrives"),
        lines: [
          ...(days.arrivalMinor > 0 ? [pays(days.arrivalMinor, t("atDoor"))] : []),
          ...(deposit && !cards.online ? [{ text: t("cash", { amount }) }] : []),
        ],
        quiet: true,
      },
      { on: departure, title: t("leaves"), lines: [], quiet: true },
      ...(deposit
        ? [{ on: deposit.returnOn, lines: [{ text: t(cards.online ? "back" : "cashBack") }] }]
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
    const early = q.dueNowMinor;
    const late = [
      ...new Set(
        plan.parts.flatMap((p) =>
          p.trigger === "before_arrival" && !atTheDoor(p) ? [p.offsetDays] : [],
        ),
      ),
    ]
      .sort((a, b) => b - a)
      .map((n) => ({ n, minor: booked(arrivalDay.minusDays(n).toString()).dueNowMinor }))
      .filter((x) => x.minor > early);
    return { events: [...byDay.values()], sentences: lines, late };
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
          label=""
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
          {example.sentences.length > 0 ? (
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
          ) : null}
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
