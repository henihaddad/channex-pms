"use client";

import { useLocale, useTranslations } from "next-intl";
import { followPlan, type StayChangePrice, type StaySum } from "@pms/core";
import { cn } from "@/components/ui";
import { day, exactMoney, shortStay } from "@/lib/format";
import { discountLabel } from "@/lib/stay-price";
import type { StayQuote } from "@/server/stays";

export type StayOffer = Extract<StayQuote, { ok: true }>;

const PARTS = [
  "nights",
  "fees",
  "extras",
  "vat",
  "cityTax",
  "other",
] as const satisfies ReadonlyArray<
  keyof StaySum extends infer K ? (K extends `${infer P}Minor` ? P : never) : never
>;

/** What the stay costs on its dates and on the new ones, part by part, in the same rows. */
export function PriceTable({ quote, price }: { quote: StayOffer; price: StayChangePrice | null }) {
  const t = useTranslations("stays");
  const locale = useLocale();
  const { before } = quote.price;
  const after = (price ?? quote.price).after;
  const amount = (minor: number) => exactMoney(minor, quote.currency, locale);
  const rows = PARTS.map((part) => ({
    part,
    was: before[`${part}Minor`],
    is: after[`${part}Minor`],
  })).filter((r) => r.was !== 0 || r.is !== 0);
  return (
    <table className="w-full border-collapse text-start tabular-nums" data-testid="stay-sums">
      <thead>
        <tr>
          <td />
          {(
            [
              ["now", quote.before],
              ["new", quote.after],
            ] as const
          ).map(([k, side]) => (
            <th
              key={k}
              scope="col"
              className="w-[30%] pb-2 ps-3 text-end align-top font-normal text-muted"
            >
              <span className={cn("block", k === "new" && "font-semibold text-foreground")}>
                {t(`dates.${k}`)}
              </span>
              <span className="block text-xs">{shortStay(side.from, side.to, locale)}</span>
              <span className="block text-xs">{t("nights", { n: side.nights })}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.part} data-part={r.part}>
            <th scope="row" className="border-t border-border py-1.5 text-start font-normal">
              {t(`dates.sum.${r.part}`)}
            </th>
            <td className="border-t border-border py-1.5 ps-3 text-end text-muted">
              {amount(r.was)}
            </td>
            <td
              className={cn("border-t border-border py-1.5 ps-3 text-end", !price && "invisible")}
            >
              {amount(r.is)}
            </td>
          </tr>
        ))}
        <tr data-part="total" className="font-bold">
          <th scope="row" className="border-t border-foreground/40 py-2 text-start">
            {t("total")}
          </th>
          <td className="border-t border-foreground/40 py-2 ps-3 text-end font-normal text-muted">
            {amount(before.totalMinor)}
          </td>
          <td
            className={cn(
              "border-t border-foreground/40 py-2 ps-3 text-end",
              !price && "invisible",
            )}
          >
            {amount(after.totalMinor)}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** Where the new price comes from, and what the whole stay would cost if it were booked today. */
export function PriceNotes({
  quote,
  onFresh,
}: {
  quote: StayOffer;
  /** Take the price of a new booking as the total agreed. */
  onFresh: (totalMinor: number) => void;
}) {
  const t = useTranslations("stays");
  const words = useTranslations("stayPrice");
  const locale = useLocale();
  const { price, basis } = quote;
  const named = (d: NonNullable<StayChangePrice["earned"]>) =>
    discountLabel({ ...d, code: null, amountMinor: 0 }, words, locale);
  const fresh =
    price.kept > 0 && basis.freshMinor !== price.after.totalMinor ? basis.freshMinor : null;
  return (
    <div className="flex flex-col gap-1 text-xs text-muted">
      <p>
        {price.added === 0
          ? t("dates.allKept")
          : price.kept === 0
            ? t("dates.allNew")
            : t("dates.split", { kept: price.kept, added: price.added })}
      </p>
      {price.earned ? (
        <p data-testid="stay-earned">{t("dates.earned", { discount: named(price.earned) })}</p>
      ) : null}
      {price.outgrown ? (
        <p data-testid="stay-outgrown">
          {t("dates.outgrown", { discount: named(price.outgrown) })}
        </p>
      ) : null}
      {price.unpriced.length > 0 ? (
        <p className="text-warning-soft-foreground">
          {t("dates.unpriced", {
            dates: price.unpriced.map((d) => day(d, locale)).join(", "),
          })}
        </p>
      ) : null}
      {fresh !== null ? (
        <p data-testid="stay-fresh">
          {t("dates.fresh", { total: exactMoney(fresh, quote.currency, locale) })}{" "}
          <button
            type="button"
            onClick={() => onFresh(fresh)}
            className="font-semibold text-accent underline-offset-2 hover:underline pointer-coarse:-my-2 pointer-coarse:min-h-11"
          >
            {t("dates.useFresh")}
          </button>
        </p>
      ) : null}
    </div>
  );
}

/** What is paid, what is still to come and when, once the stay costs this (spec 10 §10.4b). */
export function PaymentPlan({ quote, totalMinor }: { quote: StayOffer; totalMinor: number }) {
  const t = useTranslations("stays");
  const words = useTranslations("stayPrice");
  const locale = useLocale();
  const { payment, asks } = quote.basis;
  const amount = (minor: number) => exactMoney(minor, quote.currency, locale);
  const plan = followPlan({ ...payment, totalMinor });
  const now = plan.filter((x) => x.dueOn <= payment.today);
  const later = plan.filter((x) => x.dueOn > payment.today);
  const sum = (rows: ReadonlyArray<{ amountMinor: number }>) =>
    rows.reduce((n, x) => n + x.amountMinor, 0);
  const left = totalMinor - payment.receivedMinor - payment.requestedMinor - sum(plan);
  const over = payment.receivedMinor - totalMinor;
  const rows = [
    ["paid", t("dates.paid.received"), payment.receivedMinor],
    ["asked", t("dates.paid.requested"), payment.requestedMinor],
    ["today", words("today"), sum(now)],
    ...later.map((x) => [x.ruleId, words("on", { date: day(x.dueOn, locale) }), x.amountMinor]),
    ["on_site", words("onSite"), Math.max(0, left)],
  ] as Array<[string, string, number]>;
  const shown = rows.filter(([, , minor]) => minor > 0);
  if (shown.length === 0 && over <= 0) return null;
  return (
    <section className="flex flex-col gap-1.5" data-testid="stay-plan">
      <h3 className="font-semibold">{t("dates.paid.title")}</h3>
      <dl className="tabular-nums">
        {shown.map(([key, label, minor]) => (
          <div key={key} className="flex justify-between gap-4 py-0.5">
            <dt className={cn(key === "paid" && "text-muted")}>{label}</dt>
            <dd className={cn("text-end", key === "paid" && "text-muted")}>{amount(minor)}</dd>
          </div>
        ))}
      </dl>
      {over > 0 ? (
        <p className="text-warning-soft-foreground" data-testid="stay-too-much">
          {t("dates.paid.tooMuch", { amount: amount(over) })}
        </p>
      ) : left < 0 ? (
        <p className="text-warning-soft-foreground">
          {t("dates.paid.askedTooMuch", { amount: amount(-left) })}
        </p>
      ) : null}
      {plan.length > 0 ? (
        <p className="text-xs text-muted">{t(`dates.paid.${asks ?? "nobody"}`)}</p>
      ) : null}
    </section>
  );
}
