"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { LocalDate, Money, priceStay, type PricedStay } from "@pms/core";
import { Select } from "@/components/ui";
import { exactMoney, money } from "@/lib/format";
import { priceRows, vatNote } from "@/lib/stay-price";
import type { Charges, FeePlace } from "./types";

/** The stay an example is worked out for. */
export interface ExampleStay {
  nights: number;
  guests: number;
  pets: number;
  /** Booked this many days before the arrival. */
  ahead: number;
}
export const EXAMPLE_NIGHTS = [1, 2, 3, 5, 7, 14, 28] as const;
export const FIRST_EXAMPLE: ExampleStay = { nights: 7, guests: 2, pets: 0, ahead: 30 };

/** A place without a price in its calendar is shown at 100 a night, and says so. */
export const nightOf = (place: Pick<FeePlace, "nightMinor" | "currency">): number =>
  place.nightMinor ?? 100 * 10 ** Money.exponent(place.currency);

/** What that stay would pay, all in, with the engine that prices a real one. */
export function examplePrice(
  place: Pick<FeePlace, "nightMinor" | "currency" | "maxGuests">,
  charges: Charges,
  stay: ExampleStay,
  today: string,
): PricedStay {
  return priceStay({
    currency: place.currency,
    roomMinor: nightOf(place) * stay.nights,
    nights: stay.nights,
    party: { adults: Math.min(stay.guests, place.maxGuests), children: 0, pets: stay.pets },
    fees: charges.fees,
    extras: [],
    taxes: charges.taxes,
    arrivalDate: LocalDate.parse(today).plusDays(stay.ahead).toString(),
    bookedOn: today,
    discounts: charges.discounts,
  });
}

/** "What a guest pays", following every figure while it is typed. */
export function WorkedExample({
  place,
  charges,
  today,
}: {
  place: FeePlace;
  charges: Charges;
  today: string;
}) {
  const t = useTranslations("feesPage");
  const tp = useTranslations("stayPrice");
  const locale = useLocale();
  const [stay, setStay] = useState<ExampleStay>({
    ...FIRST_EXAMPLE,
    guests: Math.min(FIRST_EXAMPLE.guests, place.maxGuests),
  });
  const set = (part: Partial<ExampleStay>) => setStay((s) => ({ ...s, ...part }));
  const { currency } = place;
  const priced = examplePrice(place, charges, stay, today);
  const words = (key: string, values?: Record<string, string | number>) => tp(key, values);
  const rows = priceRows({ ...priced, currency, nights: stay.nights }, words, locale);
  const vat = vatNote({ ...priced, currency }, words, locale);
  // the days that earn or lose a discount are the ones worth trying
  const days = [
    1,
    30,
    charges.discounts.lastMinuteDays,
    charges.discounts.earlyBirdDays,
    stay.ahead,
  ];
  const petFee = charges.fees.some((f) => f.kind === "pet");
  return (
    <section
      aria-labelledby="example-title"
      className="rounded-card border border-border bg-background p-4.5"
      data-testid="worked-example"
    >
      <h3 id="example-title" className="text-sm font-bold">
        {t("example.title")}
      </h3>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Select
          size="sm"
          aria-label={t("example.nights")}
          value={String(stay.nights)}
          onChange={(v) => set({ nights: Number(v) })}
          options={EXAMPLE_NIGHTS.map((n) => ({
            value: String(n),
            label: t("nights", { count: n }),
          }))}
          testId="example-nights"
        />
        <Select
          size="sm"
          aria-label={t("example.guests")}
          value={String(stay.guests)}
          onChange={(v) => set({ guests: Number(v) })}
          options={Array.from({ length: Math.max(1, place.maxGuests) }, (_, i) => ({
            value: String(i + 1),
            label: t("guests", { count: i + 1 }),
          }))}
          testId="example-guests"
        />
        <Select
          size="sm"
          aria-label={t("example.ahead")}
          value={String(stay.ahead)}
          onChange={(v) => set({ ahead: Number(v) })}
          options={[...new Set(days)]
            .sort((a, b) => a - b)
            .map((n) => ({ value: String(n), label: t("ahead", { days: n }) }))}
          className={petFee ? "" : "col-span-2"}
          testId="example-ahead"
        />
        {petFee ? (
          <Select
            size="sm"
            aria-label={t("example.pets")}
            value={String(stay.pets)}
            onChange={(v) => set({ pets: Number(v) })}
            options={[0, 1, 2].map((n) => ({
              value: String(n),
              label: t("pets", { count: n }),
            }))}
            testId="example-pets"
          />
        ) : null}
      </div>
      <dl className="mt-4 space-y-2 text-sm">
        {rows.map((r) => (
          <div key={r.key} className="flex justify-between gap-4">
            <dt className="min-w-0 text-muted">{r.label}</dt>
            <dd className="shrink-0 tabular-nums">
              <bdi dir="ltr">{exactMoney(r.minor, currency, locale)}</bdi>
            </dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-border pt-2.5 text-base font-bold">
          <dt>{tp("total")}</dt>
          <dd className="tabular-nums" data-testid="example-total">
            <bdi dir="ltr">{exactMoney(priced.totalMinor, currency, locale)}</bdi>
          </dd>
        </div>
      </dl>
      {vat ? <p className="mt-1.5 text-xs text-muted">{vat}</p> : null}
      <p className="mt-3 text-xs leading-relaxed text-muted">
        {place.nightMinor === null
          ? t("example.noPrices", { price: money(nightOf(place), currency, locale) })
          : t("example.from", { price: money(place.nightMinor, currency, locale) })}
      </p>
    </section>
  );
}
