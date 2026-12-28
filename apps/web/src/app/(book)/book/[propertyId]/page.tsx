import Link from "@/components/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { channelComparison, LocalDate, Money, quote } from "@pms/core";
import { asSystem, DrizzleBookingEngineRepository } from "@pms/db";
import { freeInstead, parsePolicy, searchProperty, stayCalendar } from "@pms/jobs";
import { container } from "@/server/container";
import { propertySite } from "@/server/booking-engine";
import { dayInWords, dayMonth, money, nightsBetween, townAndCountry } from "@/lib/format";
import { amenityName } from "@/lib/amenities";
import { isDay } from "@/lib/from-address";
import { Dots } from "@/components/dots";
import { Gallery } from "@/components/gallery";
import { Eyebrow, SiteMain } from "@/components/site";
import { BookFooter, BookHeader } from "../chrome";
import { discountLabel, galleryWords, stayRange } from "../labels";
import { addressWith, searchOf, type SearchParams } from "../search-params";
import { BookingPanel, type PanelOffer, type WayOut } from "./booking-panel";
import { EmbedResizer } from "./embed-resizer";
import { Nights } from "./nights";

export async function generateMetadata({ params }: { params: Promise<{ propertyId: string }> }) {
  const { propertyId } = await params;
  const [site, t] = await Promise.all([propertySite(propertyId), getTranslations("book")]);
  return { title: site?.title ?? t("title") };
}

/**
 * A property on the booking site (spec 10 §10.2 steps 1–3; persona: the guest deciding
 * where to stay): photos, what it is and who it sleeps, the description and what is
 * there, a month of nightly prices read from our own ARI on which two taps pick a stay,
 * the house terms, and the booking card that holds the room. Dates that are gone lead to
 * the nearest free ones, and on a phone the price stays in reach at the bottom.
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
  const { arrival, departure, adults, children } = searchOf(sp);
  const data = await asSystem(c.db.db, orgId, async (tx) => {
    const repo = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
    const [property] = await repo.storefront({ propertyId });
    if (!property) return null;
    const extras = (await repo.extras(propertyId)).filter((e) => e.active && !e.needsConfirmation);
    const today = c.clock.today(property.timezone).toString();
    const wish =
      arrival !== null && departure !== null
        ? { arrivalDate: arrival, departureDate: departure, adults, children }
        : null;
    const search = wish
      ? await searchProperty(c, tx, orgId, propertyId, { ...wish, promoCode: sp.promo ?? null })
      : null;
    const calendar = await stayCalendar(c, tx, orgId, propertyId, {
      month: monthShown(sp.month, arrival, today),
      today,
      arrivalDate: arrival,
      party: { adults, children },
    });
    const instead =
      wish && search?.offers.length === 0
        ? await freeInstead(c, tx, orgId, propertyId, { ...wish, today })
        : [];
    return { property, extras, search, today, calendar, instead };
  });
  if (!data) notFound();
  const { property: p, extras, search, today, calendar, instead } = data;
  const embed = Boolean(sp.embed);
  const cur = p.currency;
  const policy = parsePolicy(p.policy?.cancellation ?? null);
  const compareLabel = (perNight: number, nights = 1) => {
    const cmp = channelComparison(Money.of(perNight, cur), p.pricing, p.listedOn, nights);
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
  const dearerElsewhere = compareLabel(10_000) !== null;
  const terms =
    policy.type === "non_refundable"
      ? t("termsNonRefundable")
      : policy.type === "first_night"
        ? t("termsFirstNight")
        : arrival !== null
          ? t("termsFreeUntil", {
              date: dayMonth(
                LocalDate.parse(arrival).plusDays(-policy.freeUntilDaysBefore).toString(),
                locale,
              ),
            })
          : t("termsFreeDays", { days: policy.freeUntilDaysBefore });
  const offers: PanelOffer[] | null = search
    ? search.offers.map((offer) => ({
        offer,
        compare: compareLabel(Math.round(offer.roomMinor / offer.nights), offer.nights),
        terms,
      }))
    : null;
  const where = townAndCountry(p.address, locale);
  const rating =
    p.reviews.count > 0 ? (p.reviews.ratingSum / p.reviews.count / 2).toFixed(2) : null;
  const facts = [
    p.sleeps ? t("sleepsCap", { count: p.sleeps }) : null,
    rating ? t("ratingLine", { rating, count: p.reviews.count }) : null,
  ].filter(Boolean);
  // what somebody was told before does not follow them to other dates
  const href = (changes: Record<string, string | null>) =>
    addressWith({ ...sp }, { error: null, ...changes });
  const stayNights = arrival !== null && departure !== null ? nightsBetween(arrival, departure) : 1;
  const { firstLeave } = calendar;
  const tooMany =
    p.sleeps !== null && adults + children > p.sleeps ? t("tooMany", { count: p.sleeps }) : null;
  // the nights are free, only too few of them
  const tooFew =
    departure !== null && firstLeave !== null && firstLeave > departure
      ? nightsBetween(arrival!, firstLeave)
      : null;
  const waysOut: WayOut[] =
    tooMany !== null || arrival === null || departure === null
      ? []
      : [
          ...(tooFew !== null && firstLeave !== null
            ? [
                {
                  lead: t("stayDays.atLeast", { nights: tooFew }),
                  links: [
                    {
                      href: href({ departure: firstLeave }),
                      label: t("stayDays.until", { day: dayInWords(firstLeave, locale, true) }),
                    },
                  ],
                },
              ]
            : []),
          ...(instead.length > 0
            ? [
                {
                  lead: t("instead", { nights: stayNights }),
                  links: instead.map((s) => ({
                    href: href({
                      arrival: s.arrivalDate,
                      departure: s.departureDate,
                      month: s.arrivalDate.slice(0, 7),
                    }),
                    label: stayRange(s.arrivalDate, s.departureDate, locale),
                  })),
                },
              ]
            : []),
        ];
  // the figure on the booking card's button before anything is added to it
  const first = search?.offers[0];
  const totalMinor =
    first && arrival !== null && departure !== null
      ? quote({
          offer: first,
          adults,
          children,
          extras: [],
          promo: search.promo,
          direct: search.direct,
          taxes: p.settings.taxes,
          guarantee: p.settings.guarantee,
          nowIso: `${today}T00:00:00Z`,
          arrivalDate: arrival,
          departureDate: departure,
        }).totalMinor
      : null;
  const lat = Number(p.settings.lat);
  const lng = Number(p.settings.lng);
  const onMap = Boolean(p.settings.lat && p.settings.lng) && Number.isFinite(lat + lng);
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
        <Gallery
          photos={p.photos.map((x) => ({ id: x.id, src: x.storageKey }))}
          title={p.title}
          seed={p.id}
          words={galleryWords(t, p.photos.length)}
          plain={embed}
        />
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,3fr)_380px]">
          <div className="flex min-w-0 flex-col gap-7">
            <div>
              {where ? <Eyebrow>{where}</Eyebrow> : null}
              <h1 className="mt-1.5 font-display text-[32px] leading-[1.05] font-extrabold tracking-[-0.025em] text-foreground sm:text-[40px]">
                <bdi>{p.title}</bdi>
              </h1>
              {facts.length ? (
                <p className="mt-2 text-[15px] text-muted">
                  <Dots parts={facts} />
                </p>
              ) : null}
              {onMap ? (
                // the area and not the door: two decimals are about a kilometre
                <p className="mt-1.5 text-sm">
                  <a
                    href={`https://www.openstreetmap.org/#map=14/${lat.toFixed(2)}/${lng.toFixed(2)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline underline-offset-2"
                    data-testid="area"
                  >
                    {t("area")}
                  </a>
                </p>
              ) : null}
            </div>
            {p.settings.description ? (
              <p className="max-w-[640px] text-base leading-relaxed whitespace-pre-line" dir="auto">
                {p.settings.description}
              </p>
            ) : null}
            {p.settings.attributes.length > 0 ? (
              <section>
                <h2 className="text-lg font-bold">{t("whatsHere")}</h2>
                <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2">
                  {p.settings.attributes.map((a) => (
                    <li key={a} className="flex items-center gap-2 text-sm">
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-accent"
                        aria-hidden="true"
                      />
                      <bdi>{amenityName(a, locale)}</bdi>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <Nights
              calendar={calendar}
              currency={cur}
              arrival={arrival}
              departure={departure}
              today={today}
              cheaper={dearerElsewhere}
              note={tooMany}
              refused={
                search?.offers.length === 0
                  ? { why: tooFew === null ? t("noResultsShort") : null, waysOut }
                  : null
              }
              href={href}
              t={t}
              locale={locale}
            />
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
              // stays at the bottom of the screen until the booking card itself comes into view
              <a
                href={totalMinor === null && tooMany === null ? "#nights" : "#book"}
                className="sticky bottom-3 z-10 flex items-center justify-between gap-3 rounded-full bg-foreground py-2 ps-5 pe-2 text-white shadow-float lg:hidden"
                data-testid="book-bar"
              >
                <span className="min-w-0 truncate text-sm">
                  {totalMinor !== null ? (
                    <>
                      <strong className="text-base">{money(totalMinor, cur, locale)}</strong>
                      {" · "}
                      {t("stayDays.nights", { nights: stayNights })}
                    </>
                  ) : tooMany !== null ? (
                    t("sleepsCap", { count: p.sleeps ?? 0 })
                  ) : tooFew !== null ? (
                    t("barLeast", { nights: tooFew })
                  ) : search ? (
                    t("barNothing")
                  ) : p.minRateMinor !== null ? (
                    <>
                      {t("from")}{" "}
                      <strong className="text-base">{money(p.minRateMinor, cur, locale)}</strong> /{" "}
                      {t("night")}
                    </>
                  ) : (
                    t("chooseDates")
                  )}
                </span>
                <span className="shrink-0 rounded-full bg-accent px-4 py-2 text-sm font-bold">
                  {t(totalMinor !== null ? "book" : tooMany !== null ? "guests" : "pickDates")}
                </span>
              </a>
            )}
          </div>
          <BookingPanel
            propertyId={propertyId}
            currency={cur}
            sp={{
              arrival: arrival ?? undefined,
              departure: departure ?? undefined,
              adults,
              children,
              promo: sp.promo,
              embed: sp.embed,
            }}
            offers={offers}
            extras={extras}
            taxes={p.settings.taxes}
            guarantee={p.settings.guarantee}
            promo={search?.promo ?? null}
            direct={search?.direct ?? null}
            nowIso={`${today}T00:00:00Z`}
            fromMinor={p.minRateMinor}
            fromCompare={p.minRateMinor !== null ? compareLabel(p.minRateMinor) : null}
            scarce={p.kind === "multi_unit"}
            error={
              search?.promoProblem ??
              (sp.error
                ? t.has(`errors.${sp.error}`)
                  ? t(`errors.${sp.error}`)
                  : t("errors.generic")
                : null)
            }
            nothing={tooMany ?? (tooFew === null ? t("noResults") : null)}
            waysOut={waysOut}
            guests={{
              adults: upTo(1, Math.max(p.sleeps ?? 12, adults)).map((n) => [
                n,
                t("adultCount", { count: n }),
              ]),
              children: upTo(0, Math.max((p.sleeps ?? 9) - 1, children)).map((n) => [
                n,
                t("childCount", { count: n }),
              ]),
            }}
            labels={{
              bookTitle: t("bookTitle"),
              chooseDates: t("chooseDates"),
              from: t("from"),
              night: t("night"),
              checkIn: t("checkIn"),
              checkOut: t("checkOut"),
              adults: t("adults"),
              children: t("children"),
              checkPrices: t("checkPrices"),
              update: t("update"),
              rate: t("rate"),
              directOnly: t("directOnly"),
              left1: t("roomsLeft", { count: 1 }),
              left2: t("roomsLeft", { count: 2 }),
              extras: t("extras"),
              per_stay: t("perStayShort"),
              per_night: t("night"),
              per_person: t("perPerson"),
              nightsTimes: t("nightsTimes", { nights: stayNights, price: "{price}" }),
              off: discountLabel(t, search?.direct, locale),
              offCode: search?.promo
                ? discountLabel(t, { kind: "promo", bps: null }, locale, search.promo.code)
                : t("discount"),
              codeBeaten: search?.promo
                ? t("codeBeaten", { code: search.promo.code })
                : t("discount"),
              insteadOf: t("insteadOf"),
              vat: t("vat"),
              cityTax: t("cityTax"),
              total: t("total"),
              book: t("bookTotal", { total: "{total}" }),
              instant: t("instant"),
              noFee: t("noFee"),
              payPercent: t("payPercent", { percent: "{percent}" }),
              payNow: t("payNow", { amount: "{amount}" }),
              cardHeld: t("cardHeld"),
              payAtProperty: t("payAtProperty"),
            }}
          />
        </div>
      </SiteMain>
      <BookFooter org={org} embed={embed} />
    </>
  );
}

const upTo = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(1, to - from + 1) }, (_, i) => from + i);

/** The month the nightly prices show: the one asked for, the arrival's, or this one. */
function monthShown(asked: string | undefined, arrival: string | null, today: string): string {
  const month = `${asked ?? ""}-01`;
  if (isDay(month) && month.slice(0, 7) >= today.slice(0, 7)) return month;
  return arrival !== null && arrival > today ? arrival : today;
}
