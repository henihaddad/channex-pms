import Link from "@/components/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { channelComparison, LocalDate, Money, nightlyPrices } from "@pms/core";
import { asSystem, DrizzleBookingEngineRepository } from "@pms/db";
import { directTerms, parsePolicy, searchProperty, type PropertySearch } from "@pms/jobs";
import { container } from "@/server/container";
import { propertySite } from "@/server/booking-engine";
import { dayMonth, dotted, money } from "@/lib/format";
import { Eyebrow, Photo, SiteMain } from "@/components/site";
import { cn } from "@/components/ui";
import { BookFooter, BookHeader } from "../chrome";
import { stayRange } from "../labels";
import type { SearchParams } from "../search-form";
import { BookingPanel, type PanelOffer } from "./booking-panel";
import { EmbedResizer } from "./embed-resizer";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export async function generateMetadata({ params }: { params: Promise<{ propertyId: string }> }) {
  const { propertyId } = await params;
  const [site, t] = await Promise.all([propertySite(propertyId), getTranslations("book")]);
  return {
    title: site?.title ?? t("title"),
    ...(site?.sample ? { robots: { index: false, follow: false } } : {}),
  };
}

/**
 * A property on the booking site (spec 10 §10.2 steps 1–3; persona: the guest deciding
 * where to stay): photos, what it is and who it sleeps, the description and what is
 * there, a month of nightly prices read from our own ARI, the house terms, and the
 * booking card that holds the room.
 */
export default async function PropertyBookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ propertyId: string }>;
  searchParams: Promise<SearchParams & { month?: string }>;
}) {
  const [{ propertyId }, sp] = await Promise.all([params, searchParams]);
  // one cached read gives the tenant, the brand and the name (the title asked for it already)
  const [site, t, locale, c] = await Promise.all([
    propertySite(propertyId),
    getTranslations("book"),
    getLocale(),
    container(),
  ]);
  if (!site) notFound();
  const { orgId, org } = site;
  const adults = Number(sp.adults ?? 2);
  const children = Number(sp.children ?? 0);
  const data = await asSystem(c.db.db, orgId, async (tx) => {
    const repo = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
    const [property] = await repo.storefront({ propertyId });
    if (!property) return null;
    const extras = (await repo.extras(propertyId)).filter((e) => e.active);
    let search: PropertySearch | null = null;
    if (sp.arrival && sp.departure)
      search = await searchProperty(c, tx, orgId, propertyId, {
        arrivalDate: sp.arrival,
        departureDate: sp.departure,
        adults,
        children,
        promoCode: sp.promo ?? null,
      });
    const today = c.clock.today(property.timezone);
    const month = monthOf(sp.month, sp.arrival, today);
    const next = addMonths(month, 1);
    const dates: string[] = [];
    for (let d = month; d.isBefore(next); d = d.plusDays(1)) dates.push(d.toString());
    const nightly = nightlyPrices(
      await repo.searchable(propertyId, month.toString(), next.toString()),
      dates,
      adults + children,
    );
    const terms = await directTerms(c, tx, orgId, propertyId, c.clock.now().toString());
    return { property, extras, search, today: today.toString(), month, dates, nightly, terms };
  });
  if (!data) notFound();
  const { property: p, extras, search, today, month, dates, nightly, terms: payTerms } = data;
  const embed = Boolean(sp.embed);
  const cur = p.currency;
  const policy = parsePolicy(p.policy?.cancellation ?? null);
  const compareLabel = (perNight: number) => {
    const cmp = channelComparison(Money.of(perNight, cur), p.pricing, p.listedOn);
    return cmp
      ? {
          minor: cmp.price.minor,
          label: t("onChannel", {
            price: money(cmp.price.minor, cur, locale),
            channel: t(`channel.${cmp.channel}`),
          }),
        }
      : null;
  };
  const terms =
    policy.type === "non_refundable"
      ? t("termsNonRefundable")
      : policy.type === "first_night"
        ? t("termsFirstNight")
        : sp.arrival
          ? t("termsFreeUntil", {
              date: dayMonth(
                LocalDate.parse(sp.arrival).plusDays(-policy.freeUntilDaysBefore).toString(),
                locale,
              ),
            })
          : t("termsFreeDays", { days: policy.freeUntilDaysBefore });
  const offers: PanelOffer[] | null = search
    ? search.offers.map((offer) => ({
        offer,
        compare: compareLabel(Math.round(offer.roomMinor / offer.nights)),
        terms,
      }))
    : null;
  // what the booking card shows first, for the bar on a phone
  const barPrice = offers?.[0]
    ? Math.round(offers[0].offer.roomMinor / offers[0].offer.nights)
    : p.minRateMinor;
  const where = [p.address.city, p.address.country].filter(Boolean).join(", ");
  const rating =
    p.reviews.count > 0 ? (p.reviews.ratingSum / p.reviews.count / 2).toFixed(2) : null;
  const facts = dotted(
    locale,
    p.sleeps ? t("sleepsCap", { count: p.sleeps }) : null,
    rating ? t("ratingLine", { rating, count: p.reviews.count }) : null,
  );
  const query = (extra: Record<string, string>) =>
    new URLSearchParams(
      Object.entries({ ...sp, ...extra }).filter(([, v]) => typeof v === "string" && v) as [
        string,
        string,
      ][],
    ).toString();
  const stayNights =
    sp.arrival && sp.departure
      ? Math.max(1, LocalDate.parse(sp.arrival).daysUntil(LocalDate.parse(sp.departure)))
      : 1;
  const inStay = (d: string) =>
    Boolean(sp.arrival && sp.departure && d >= sp.arrival && d < sp.departure);
  const lead = LocalDate.parse(dates[0]!).dayOfWeek - 1;
  const monthName = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${dates[0]}T00:00:00Z`));
  const photos = p.photos.slice(0, 5);
  const guestOptions = (
    [
      [1, 0],
      [2, 0],
      [2, 1],
      [2, 2],
      [3, 0],
      [4, 0],
      [5, 0],
      [6, 0],
    ] as Array<[number, number]>
  ).filter(([a, ch]) => !(a === adults && ch === children));
  guestOptions.unshift([adults, children]);
  const goodToKnow = [
    p.policy
      ? t("goodCheckTimes", {
          in: p.policy.checkInTime.slice(0, 5),
          out: p.policy.checkOutTime.slice(0, 5),
        })
      : null,
    policy.type === "flexible"
      ? t("goodCancelFlexible", { days: policy.freeUntilDaysBefore })
      : policy.type === "first_night"
        ? t("termsFirstNight")
        : t("termsNonRefundable"),
    p.settings.taxes.cityTaxPerPersonNightMinor > 0
      ? t("goodCityTax", {
          amount: money(p.settings.taxes.cityTaxPerPersonNightMinor, cur, locale),
        })
      : null,
    p.settings.taxes.vatBps > 0 ? t("goodVat", { percent: p.settings.taxes.vatBps / 100 }) : null,
  ].filter(Boolean);
  return (
    <>
      {embed ? <EmbedResizer /> : null}
      <BookHeader org={org} embed={embed} />
      <SiteMain id="main" className="flex flex-col gap-6 pt-7 pb-12">
        {embed ? null : (
          <p className="text-[13px] text-muted">
            <Link
              href={`/book?org=${orgId}`}
              className="text-accent hover:text-accent-soft-foreground"
            >
              {t("ourPlaces")}
            </Link>{" "}
            / {p.title}
          </p>
        )}
        <div className="grid h-[260px] grid-cols-[2fr_1fr_1fr] grid-rows-2 gap-2.5 max-sm:grid-cols-1 sm:h-[410px]">
          <Photo
            src={photos[0]?.storageKey}
            seed={p.id}
            alt={p.title}
            priority
            className="row-span-2 rounded-[18px]"
          />
          {[1, 2, 3, 4].map((i) => (
            <Photo
              key={i}
              src={photos[i]?.storageKey}
              seed={`${p.id}${i}`}
              alt=""
              className="rounded-[14px] max-sm:hidden"
            >
              {i === 4 && p.photos.length > 5 ? (
                <span className="absolute inset-0 flex items-center justify-center bg-accent-soft/70 text-[13px] font-semibold text-accent-soft-foreground">
                  {t("allPhotos", { count: p.photos.length })}
                </span>
              ) : null}
            </Photo>
          ))}
        </div>
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,3fr)_380px]">
          <div className="flex flex-col gap-7">
            <div>
              {where ? <Eyebrow>{where}</Eyebrow> : null}
              <h1 className="mt-1.5 font-display text-[32px] leading-[1.05] font-extrabold tracking-[-0.025em] text-foreground sm:text-[40px]">
                {p.title}
              </h1>
              {facts ? <p className="mt-2 text-[15px] text-muted">{facts}</p> : null}
            </div>
            {p.settings.description ? (
              <p className="as-written max-w-[640px] text-base leading-relaxed whitespace-pre-line">
                {p.settings.description}
              </p>
            ) : null}
            {p.settings.attributes.length > 0 ? (
              <section>
                <h2 className="text-lg font-bold">{t("whatsHere")}</h2>
                <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2">
                  {p.settings.attributes.map((a) => (
                    <li key={a} className="flex items-center gap-2 text-sm">
                      <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                      {a}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section aria-labelledby="nightly-title">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="nightly-title" className="text-lg font-bold">
                  {t("pricesByNight", { month: monthName })}
                </h2>
                <span className="flex gap-3 text-[13px]">
                  {month.toString() > today.slice(0, 7) + "-01" ? (
                    <Link
                      href={`?${query({ month: addMonths(month, -1).toString().slice(0, 7) })}`}
                      className="text-accent"
                      scroll={false}
                    >
                      <Arrow back /> {t("earlier")}
                    </Link>
                  ) : null}
                  <Link
                    href={`?${query({ month: addMonths(month, 1).toString().slice(0, 7) })}`}
                    className="text-accent"
                    scroll={false}
                  >
                    {t("later")} <Arrow />
                  </Link>
                </span>
              </div>
              <p className="mt-1 text-[13px] text-muted">
                {p.listedOn.length > 0 ? t("nightlyHintListed") : t("nightlyHint")}
              </p>
              <div
                className="mt-3 grid grid-cols-7 gap-1 rounded-2xl border border-border bg-surface p-3.5"
                data-testid="nightly-prices"
              >
                {DOW.map((d) => (
                  <span key={d} className="pb-1 text-center text-[11px] text-muted">
                    {t(`dow.${d}`)}
                  </span>
                ))}
                {Array.from({ length: lead }, (_, i) => (
                  <span key={`b${i}`} />
                ))}
                {dates.map((d) => {
                  const price = d < today ? null : (nightly.get(d) ?? null);
                  const picked = inStay(d);
                  const n = Number(d.slice(8));
                  const body = (
                    <>
                      <span className="text-[13px] font-semibold">{n}</span>
                      <span className="text-[10px]">
                        {price === null ? "—" : money(price, cur, locale)}
                      </span>
                    </>
                  );
                  const cls = cn(
                    "flex flex-col items-center justify-center gap-0.5 rounded-[10px] py-1.5",
                    picked
                      ? "bg-accent text-white"
                      : price === null
                        ? "text-muted/50"
                        : "text-foreground hover:bg-default",
                  );
                  return price === null ? (
                    <span key={d} className={cls} aria-label={`${n} ${t("taken")}`}>
                      {body}
                    </span>
                  ) : (
                    <Link
                      key={d}
                      href={`?${query({
                        arrival: d,
                        departure: LocalDate.parse(d).plusDays(stayNights).toString(),
                        month: d.slice(0, 7),
                      })}`}
                      className={cls}
                      scroll={false}
                    >
                      {body}
                    </Link>
                  );
                })}
              </div>
            </section>
            {goodToKnow.length > 0 ? (
              <section>
                <h2 className="text-lg font-bold">{t("goodToKnow")}</h2>
                <ul className="mt-2.5 list-disc ps-[18px] text-sm leading-[1.7] text-muted">
                  {goodToKnow.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </section>
            ) : null}
            {embed ? null : (
              <PhoneBar
                price={barPrice === null ? null : money(barPrice, cur, locale)}
                from={offers?.[0] ? null : t("from")}
                night={t("night")}
                note={
                  offers && sp.arrival && sp.departure
                    ? offers.length > 0
                      ? stayRange(sp.arrival, sp.departure, locale)
                      : t("notFree")
                    : null
                }
                action={
                  offers === null
                    ? t("checkPrices")
                    : offers.length > 0
                      ? t("book")
                      : t("changeDates")
                }
              />
            )}
          </div>
          <BookingPanel
            propertyId={propertyId}
            currency={cur}
            sp={{
              arrival: sp.arrival,
              departure: sp.departure,
              adults,
              children,
              promo: sp.promo,
              embed: sp.embed,
            }}
            offers={offers}
            extras={extras}
            taxes={p.settings.taxes}
            guarantee={p.settings.guarantee}
            terms={{
              ...payTerms,
              // the plan's name is for the people who work here
              plan: payTerms.plan && {
                id: payTerms.plan.id,
                name: "",
                parts: payTerms.plan.parts,
                keepCard: payTerms.plan.keepCard,
                deposit: payTerms.plan.deposit,
                currency: payTerms.plan.currency,
              },
            }}
            promo={search?.promo ?? null}
            nowIso={`${today}T00:00:00Z`}
            fromMinor={p.minRateMinor}
            fromCompare={p.minRateMinor !== null ? compareLabel(p.minRateMinor) : null}
            scarce={p.kind === "multi_unit"}
            error={
              (search?.promoProblem
                ? t(`promoProblem.${search.promoProblem}`, {
                    nights: search.promo?.minNights ?? 0,
                  })
                : null) ??
              (sp.error
                ? t.has(`errors.${sp.error}`)
                  ? t(`errors.${sp.error}`)
                  : t("errors.generic")
                : null)
            }
            guestOptions={guestOptions.map(([a, ch]) => ({
              value: `${a}-${ch}`,
              label: [
                t("adultCount", { count: a }),
                ...(ch ? [t("childCount", { count: ch })] : []),
              ].join(", "),
            }))}
            labels={{
              bookTitle: t("bookTitle"),
              chooseDates: t("chooseDates"),
              from: t("from"),
              night: t("night"),
              checkIn: t("checkIn"),
              checkOut: t("checkOut"),
              guests: t("guests"),
              checkPrices: t("checkPrices"),
              update: t("update"),
              noResults: t("noResults"),
              rate: t("rate"),
              directOnly: t("directOnly"),
              left1: t("roomsLeft", { count: 1 }),
              left2: t("roomsLeft", { count: 2 }),
              extras: t("extras"),
              per_stay: t("perStayShort"),
              per_night: t("night"),
              per_person: t("perPerson"),
              nightsTimes: t("nightsTimes", { nights: stayNights, price: "{price}" }),
              discount: t("discount"),
              vat: t("vat"),
              cityTax: t("cityTax"),
              total: t("total"),
              book: t("bookTotal", { total: "{total}" }),
              instant: t("instant"),
              noFee: t("noFee"),
              payNow: t("payNow", { amount: "{amount}" }),
              payNothingNow: t("payNothingNow"),
              cardHeld: t("cardHeld"),
              payToday: t("payToday"),
              payOnArrival: t("payOnArrival"),
              depositLine: t("depositLine"),
            }}
          />
        </div>
      </SiteMain>
      <BookFooter org={org} embed={embed} />
    </>
  );
}

/**
 * On a phone the booking card comes after everything there is to read about the place:
 * until it is reached, its price and the way to it stay at the bottom of the screen.
 */
function PhoneBar({
  price,
  from,
  night,
  note,
  action,
}: {
  price: string | null;
  from: string | null;
  night: string;
  note: string | null;
  action: string;
}) {
  return (
    <div
      className="sticky bottom-3 z-10 flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface py-2.5 ps-4 pe-2.5 shadow-[0_12px_32px_rgba(20,23,22,0.16)] lg:hidden"
      data-testid="phone-bar"
    >
      <p className="min-w-0 text-[13px] leading-tight text-muted">
        {price ? (
          <span className="block">
            {from ? `${from} ` : null}
            <strong className="font-display text-lg font-bold text-foreground">
              {price}
            </strong> / {night}
          </span>
        ) : null}
        {note ? <span className="mt-0.5 block truncate">{note}</span> : null}
      </p>
      <a
        href="#book"
        className="inline-flex h-11 shrink-0 items-center rounded-full bg-accent px-5 text-[15px] font-bold text-accent-foreground hover:bg-accent/90"
      >
        {action}
      </a>
    </div>
  );
}

function Arrow({ back }: { back?: boolean }) {
  return (
    <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
      {back ? "←" : "→"}
    </span>
  );
}

/** The first of the month `n` months away from the first of `month`. */
function addMonths(month: LocalDate, n: number): LocalDate {
  const index = month.year * 12 + (month.month - 1) + n;
  return LocalDate.of(Math.floor(index / 12), (index % 12) + 1, 1);
}

/** The month the nightly prices show: the one asked for, the arrival's, or this one. */
function monthOf(
  month: string | undefined,
  arrival: string | undefined,
  today: LocalDate,
): LocalDate {
  const pick = /^\d{4}-\d{2}$/.test(month ?? "")
    ? `${month}-01`
    : /^\d{4}-\d{2}-\d{2}$/.test(arrival ?? "")
      ? `${arrival!.slice(0, 7)}-01`
      : `${today.toString().slice(0, 7)}-01`;
  return LocalDate.parse(pick);
}
