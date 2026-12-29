"use client";

import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  quote as buildQuote,
  type Extra,
  type GuaranteePolicy,
  type Offer,
  type PricingDiscounts,
  type PromoCode,
  type PromoProblem,
  type QuotedPlan,
  type StayFee,
  type TaxRules,
} from "@pms/core";
import Link from "@/components/link";
import { chevron, cn } from "@/components/ui";
import { day, exactMoney, money } from "@/lib/format";
import { depositNote, planRows, priceRows, vatNote } from "@/lib/stay-price";
import { MAX_PETS } from "../asked";
import { holdAction } from "../book.actions";

export interface PanelOffer {
  offer: Offer;
  /** What this rate costs per night on the channel the property is listed on, if dearer. */
  compare: { minor: number; label: string } | null;
  /** "Free cancellation until 9 Nov", "No refund". */
  terms: string;
}

/** What turns an offer into the whole price, the same sheet the hold is priced from. */
export interface PanelSheet {
  taxes: TaxRules;
  guarantee: GuaranteePolicy;
  fees: StayFee[];
  discounts: PricingDiscounts;
  /** The payment plan that covers this place, or null: then the guarantee decides. */
  plan: QuotedPlan | null;
  /** A card can be charged here. */
  canCharge: boolean;
  bookedOn: string;
}

const control =
  "block h-[42px] w-full min-w-0 rounded-control border border-[#d5d9d7] bg-surface px-3.5 text-sm text-foreground focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30";

/**
 * The booking card beside a property (spec 10 §10.2 steps 1–3): dates and guests (a GET
 * search that reloads the offers), one radio per sellable room × rate, the extras, the
 * itemised price for the choice (BE-1, computed by the same `quote` the hold uses), and
 * the Book button that holds the room (BE-5). Every price on it is the whole price: fees,
 * discount and taxes are in the figure beside each rate, not only at the end. Without
 * JavaScript both forms still post.
 */
export function BookingPanel({
  propertyId,
  currency,
  sp,
  offers,
  others,
  because,
  arrivals,
  departures,
  extras,
  sheet,
  promo,
  promoProblem,
  fromMinor,
  fromCompare,
  error,
  scarce,
  labels,
  guests,
}: {
  propertyId: string;
  currency: string;
  sp: {
    arrival?: string;
    departure?: string;
    adults: number;
    children: number;
    pets: number;
    promo?: string;
    embed?: string;
  };
  offers: PanelOffer[] | null;
  /** What is free instead, when nothing is on the dates asked for. */
  others: Array<{ how: string; dates: string; nights: string; total: string; href: string }>;
  /** Why these dates cannot be booked when it is not that they are taken. */
  because: string | null;
  /** The days the host's booking rules leave to choose from. */
  arrivals: { min: string; max: string | undefined };
  departures: { min: string; max: string | undefined };
  extras: Extra[];
  sheet: PanelSheet;
  promo: PromoCode | null;
  promoProblem: PromoProblem | null;
  fromMinor: number | null;
  fromCompare: { minor: number; label: string } | null;
  error: string | null;
  /** Rooms of a kind: "2 left" means something. A single unit is always the last one. */
  scarce: boolean;
  labels: Record<string, string>;
  /** As many guests as the place sleeps, in words. */
  guests: Record<"adults" | "children", Array<{ value: number; label: string }>>;
}) {
  const locale = useLocale();
  const t = useTranslations("stayPrice");
  const [picked, setPicked] = useState(0);
  const [chosen, setChosen] = useState<string[]>([]);
  const [pets, setPets] = useState(sp.pets);
  const searchRef = useRef<HTMLFormElement>(null);
  const panel = useRef<HTMLElement>(null);
  const reached = useReached(panel);
  const current = offers?.[picked] ?? offers?.[0] ?? null;
  const priced = (offer: Offer) =>
    buildQuote({
      offer,
      adults: sp.adults,
      children: sp.children,
      pets,
      extras: extras.filter((e) => chosen.includes(e.id)).map((extra) => ({ extra, quantity: 1 })),
      promo,
      taxes: sheet.taxes,
      guarantee: sheet.guarantee,
      fees: sheet.fees,
      discounts: sheet.discounts,
      plan: sheet.plan,
      canCharge: sheet.canCharge,
      bookedOn: sheet.bookedOn,
      arrivalDate: sp.arrival ?? "",
      departureDate: sp.departure ?? "",
    });
  const q = current ? priced(current.offer) : null;
  const fullNight = current
    ? Math.round(current.offer.roomMinor / current.offer.nights)
    : fromMinor;
  const perNight =
    q && q.discountMinor > 0 ? Math.round((q.roomMinor - q.discountMinor) / q.nights) : fullNight;
  const compare = current ? current.compare : fromCompare;
  const takesPets = sheet.fees.some((f) => f.kind === "pet");
  const problem = promoProblem ?? q?.codeProblem ?? null;
  const plan = q ? planRows(q, t, locale) : [];
  const included = q ? vatNote(q, t, locale) : null;
  const deposit = q ? depositNote(q.deposit, q.currency, t, locale) : null;
  const dueMinor = q ? q.dueNowMinor + q.byHandMinor : 0;
  const resubmit = () => {
    const f = searchRef.current;
    if (!f) return;
    const a = (f.elements.namedItem("arrival") as HTMLInputElement | null)?.value;
    const d = (f.elements.namedItem("departure") as HTMLInputElement | null)?.value;
    if (a && d && a < d) f.requestSubmit();
  };
  return (
    <aside
      ref={panel}
      id="book"
      className="flex scroll-mt-4 flex-col gap-3.5 rounded-2xl border border-border bg-surface p-[22px] shadow-[0_12px_32px_rgba(20,23,22,0.06)] lg:sticky lg:top-5"
      aria-label={labels.bookTitle}
    >
      {/* on a phone the card is a long way down: its price and its button come along until then */}
      {sp.embed || reached ? null : (
        <div
          className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-4 border-t border-border bg-surface/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm lg:hidden"
          data-testid="book-bar"
        >
          <p className="min-w-0 leading-tight">
            {q ? (
              <>
                <strong className="block text-lg font-extrabold">
                  {money(q.totalMinor, currency, locale)}
                </strong>
                <span className="text-[13px] text-muted">{labels.forNights}</span>
              </>
            ) : offers?.length === 0 ? (
              <span className="text-sm font-semibold">{labels.notThen}</span>
            ) : perNight === null ? (
              <span className="text-sm text-muted">{labels.chooseDates}</span>
            ) : (
              <>
                <span className="block text-[13px] text-muted">{labels.from}</span>
                <strong className="text-lg font-extrabold">
                  {money(perNight, currency, locale)}
                </strong>{" "}
                <span className="text-[13px] text-muted">/ {labels.night}</span>
              </>
            )}
          </p>
          <a
            href="#book"
            className="inline-flex h-11 shrink-0 items-center rounded-full bg-accent px-6 text-[15px] font-bold text-accent-foreground"
          >
            {q ? labels.bookShort : offers?.length === 0 ? labels.otherDates : labels.checkPrices}
          </a>
        </div>
      )}
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {perNight === null ? (
          <strong className="font-display text-xl font-bold">{labels.chooseDates}</strong>
        ) : (
          <>
            {current ? null : <span className="text-sm text-muted">{labels.from}</span>}
            {fullNight !== null && fullNight > perNight ? (
              <s className="text-base text-muted">{money(fullNight, currency, locale)}</s>
            ) : null}
            <strong className="font-display text-[28px] font-bold">
              {money(perNight, currency, locale)}
            </strong>
            <span className="text-sm text-muted">/ {labels.night}</span>
          </>
        )}
        {compare ? (
          <span className="ms-auto rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-accent-soft-foreground">
            {compare.label}
          </span>
        ) : null}
      </div>

      <form
        ref={searchRef}
        action={`/book/${propertyId}`}
        method="get"
        className="flex flex-col gap-3.5"
        data-testid="search"
      >
        {sp.embed ? <input type="hidden" name="embed" value="1" /> : null}
        <div className="grid grid-cols-2 gap-2">
          <Labelled text={labels.checkIn!}>
            {/* keyed: a press on a night or on other dates must show here too, whatever was typed */}
            <input
              key={sp.arrival}
              type="date"
              name="arrival"
              required
              defaultValue={sp.arrival}
              {...arrivals}
              onChange={resubmit}
              data-testid="date-arrival"
              className={control}
            />
          </Labelled>
          <Labelled text={labels.checkOut!}>
            <input
              key={sp.departure}
              type="date"
              name="departure"
              required
              defaultValue={sp.departure}
              {...departures}
              onChange={resubmit}
              data-testid="date-departure"
              className={control}
            />
          </Labelled>
        </div>
        <div className={cn("grid grid-cols-2 gap-2", takesPets && "sm:grid-cols-[1fr_1fr_auto]")}>
          {(["adults", "children"] as const).map((who) => (
            <Labelled key={who} text={labels[who]!}>
              <span className="relative">
                <select
                  key={sp[who]}
                  name={who}
                  defaultValue={sp[who]}
                  onChange={resubmit}
                  className={cn(control, "appearance-none truncate pe-8")}
                >
                  {guests[who].map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {chevron}
              </span>
            </Labelled>
          ))}
          {takesPets ? (
            <Labelled text={labels.pets!}>
              {/* pets change the price and nothing else: no new search */}
              <span className="relative">
                <select
                  name="pets"
                  value={pets}
                  onChange={(e) => setPets(Number(e.target.value))}
                  className={cn(control, "min-w-[4.5rem] appearance-none pe-8")}
                  data-testid="pets"
                >
                  {Array.from({ length: MAX_PETS + 1 }, (_, n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                {chevron}
              </span>
            </Labelled>
          ) : null}
        </div>
        <details className="text-sm" open={Boolean(sp.promo) || undefined}>
          <summary className="w-fit cursor-pointer list-none text-[13px] font-semibold text-accent">
            {labels.haveCode}
          </summary>
          <div className="mt-2 flex gap-2">
            <input
              name="promo"
              defaultValue={sp.promo}
              aria-label={labels.promo}
              autoComplete="off"
              spellCheck={false}
              className={cn(control, "uppercase")}
              data-testid="promo"
            />
            <button
              type="submit"
              className="h-[42px] shrink-0 rounded-full border border-border px-4 text-sm font-semibold hover:bg-default"
              data-testid="apply-promo"
            >
              {labels.apply}
            </button>
          </div>
          {sp.promo && problem ? (
            <p className="mt-1.5 text-[13px] text-danger" role="status" data-testid="promo-problem">
              {problem.kind === "too_short"
                ? t("codeProblem.too_short", { count: problem.minNights })
                : problem.kind === "stay_too_early"
                  ? t("codeProblem.stay_too_early", { date: day(problem.from, locale) })
                  : problem.kind === "stay_too_late"
                    ? t("codeProblem.stay_too_late", { date: day(problem.to, locale) })
                    : t(`codeProblem.${problem.kind}`)}
            </p>
          ) : q?.codeBeaten ? (
            <p className="mt-1.5 text-[13px] text-muted" role="status" data-testid="promo-beaten">
              {t("codeBeaten")}
            </p>
          ) : null}
        </details>
        {offers === null ? (
          <button
            type="submit"
            className="inline-flex h-12 items-center justify-center rounded-full bg-accent text-[15px] font-bold text-accent-foreground hover:bg-accent/90"
            data-testid="search-submit"
          >
            {labels.checkPrices}
          </button>
        ) : (
          <noscript>
            <button type="submit" className="text-sm font-semibold text-accent underline">
              {labels.update}
            </button>
          </noscript>
        )}
      </form>

      {error ? (
        <p
          className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {offers !== null && offers.length === 0 ? (
        <div data-testid="no-offers">
          <p className="rounded-xl bg-default px-3 py-3 text-sm text-muted" role="status">
            {because ? (
              <span className="block font-semibold text-foreground">{because}</span>
            ) : null}
            {others.length > 0 ? labels.othersLead : because ? null : labels.noResults}
          </p>
          {others.length > 0 ? (
            <ul className="mt-2 flex flex-col gap-2" data-testid="other-dates">
              {others.map((o) => (
                <li key={o.href}>
                  <Link
                    href={o.href}
                    scroll={false}
                    className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-border px-3 py-2 hover:border-accent"
                    data-testid="other-date"
                  >
                    <span className="min-w-0">
                      <span className="block text-xs text-muted">{o.how}</span>
                      <strong className="text-sm">{o.dates}</strong>
                    </span>
                    <span className="shrink-0 text-end">
                      <strong className="block text-sm tabular-nums">{o.total}</strong>
                      <span className="text-xs text-muted">{o.nights}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {offers && offers.length > 0 && current && q ? (
        <form action={holdAction} className="flex flex-col gap-3.5">
          <input type="hidden" name="propertyId" value={propertyId} />
          <input type="hidden" name="arrival" value={sp.arrival} />
          <input type="hidden" name="departure" value={sp.departure} />
          <input type="hidden" name="adults" value={sp.adults} />
          <input type="hidden" name="children" value={sp.children} />
          <input type="hidden" name="pets" value={pets} />
          {/* a code that does not work here must not stop the guest from booking */}
          <input type="hidden" name="promo" value={problem ? "" : (sp.promo ?? "")} />
          {sp.embed ? <input type="hidden" name="embed" value="1" /> : null}
          <fieldset className="flex flex-col gap-2" data-testid="offers">
            <legend className="sr-only">{labels.rate}</legend>
            {offers.map((o) => (
              <label
                key={`${o.offer.roomTypeId}:${o.offer.ratePlanId}`}
                className={cn(
                  "flex cursor-pointer gap-2.5 rounded-xl px-3 py-2.5 text-[13px]",
                  o === current ? "border-2 border-accent" : "border border-[#d5d9d7]",
                )}
                data-testid="offer"
              >
                <input
                  type="radio"
                  name="offer"
                  value={`${o.offer.roomTypeId}:${o.offer.ratePlanId}`}
                  checked={o === current}
                  onChange={() => setPicked(offers.indexOf(o))}
                  className="mt-0.5 accent-accent"
                />
                <span className="min-w-0">
                  <strong>
                    {offers.some((x) => x.offer.roomTypeId !== o.offer.roomTypeId)
                      ? `${o.offer.roomTypeTitle} · `
                      : ""}
                    {o.offer.ratePlanTitle} ·{" "}
                    <span data-testid="offer-total">
                      {money(priced(o.offer).totalMinor, currency, locale)}
                    </span>
                  </strong>
                  <span className="block text-xs text-muted">
                    {[
                      o.terms,
                      o.offer.directOnly ? labels.directOnly : null,
                      o.offer.mealPlan,
                      scarce && o.offer.available <= 2 ? labels[`left${o.offer.available}`] : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          {extras.length > 0 ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-[13px] font-semibold">{labels.extras}</legend>
              {extras.map((e) => (
                <label key={e.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="extra"
                    value={e.id}
                    checked={chosen.includes(e.id)}
                    onChange={(ev) =>
                      setChosen((xs) =>
                        ev.target.checked ? [...xs, e.id] : xs.filter((x) => x !== e.id),
                      )
                    }
                    className="accent-accent"
                  />
                  {e.name} ({money(e.priceMinor, currency, locale)}/
                  {labels[`per_${e.per}`] ?? e.per})
                </label>
              ))}
            </fieldset>
          ) : null}
          <dl className="flex flex-col gap-1.5 text-sm" data-testid="panel-quote">
            {priceRows(q, t, locale).map((r) => (
              <Line
                key={r.key}
                label={r.label}
                value={exactMoney(r.minor, currency, locale)}
                good={r.minor < 0}
              />
            ))}
            <div className="mt-1 flex justify-between border-t border-border pt-2 font-bold">
              <dt>{t("total")}</dt>
              <dd className="tabular-nums" data-testid="panel-total">
                {exactMoney(q.totalMinor, currency, locale)}
              </dd>
            </div>
          </dl>
          {included ? <p className="-mt-2 text-xs text-muted">{included}</p> : null}
          {plan.length > 0 ? (
            <div className="rounded-xl bg-default px-3 py-2.5 text-[13px]" data-testid="panel-plan">
              <p className="mb-1 font-semibold">{t("howYouPay")}</p>
              <dl className="flex flex-col gap-1">
                {plan.map((r) => (
                  <Line
                    key={r.key}
                    label={r.label}
                    value={exactMoney(r.minor, currency, locale)}
                    muted
                  />
                ))}
              </dl>
            </div>
          ) : null}
          {deposit ? (
            <p className="-mt-1 text-xs text-muted" data-testid="panel-deposit">
              {deposit}
            </p>
          ) : null}
          <button
            type="submit"
            className="inline-flex h-12 items-center justify-center rounded-full bg-accent text-[15px] font-bold text-accent-foreground hover:bg-accent/90"
            data-testid="book-offer"
          >
            {labels.book!.replace("{total}", money(q.totalMinor, currency, locale))}
          </button>
          <p className="text-center text-xs text-muted">
            {[
              labels.instant,
              plan.length > 0
                ? null
                : dueMinor > 0
                  ? labels.payNow!.replace("{amount}", money(dueMinor, currency, locale))
                  : labels.payAtProperty,
              labels.noFee,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </form>
      ) : null}
    </aside>
  );
}

/** Has the reader come as far as this part of the page? True again only below or at it. */
function useReached(part: React.RefObject<HTMLElement | null>): boolean {
  const [reached, setReached] = useState(false);
  useEffect(() => {
    const el = part.current;
    if (!el) return;
    const watch = new IntersectionObserver(([e]) => {
      if (e) setReached(e.isIntersecting || e.boundingClientRect.top < 0);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [part]);
  return reached;
}

function Labelled({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-semibold">
      {text}
      {children}
    </label>
  );
}

function Line({
  label,
  value,
  good,
  muted,
}: {
  label: string;
  value: string;
  /** Money off, in the colour of a saving. */
  good?: boolean;
  muted?: boolean;
}) {
  return (
    <div
      className={cn("flex justify-between gap-3", good && "text-success", muted && "text-muted")}
    >
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
