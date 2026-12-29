import Link from "@/components/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import {
  addressLine,
  channelComparison,
  freeUntil,
  LocalDate,
  Money,
  nightlyPrices,
  parsePolicy,
  refusedByRules,
} from "@pms/core";
import { asSystem, DrizzleBookingEngineRepository } from "@pms/db";
import { bookingDays, priceSheet, searchProperty, type PropertySearch } from "@pms/jobs";
import { container } from "@/server/container";
import { propertySite } from "@/server/booking-engine";
import { amenityName } from "@/lib/amenities";
import { day, dayMonth, dayMonthYear, listed, money } from "@/lib/format";
import { feeWords } from "@/lib/fee-words";
import { hourText } from "@/components/rules/words";
import { ClientMessages } from "@/components/client-messages";
import { Eyebrow, SiteMain } from "@/components/site";
import { cn } from "@/components/ui";
import { askedStay } from "../asked";
import { BookFooter, BookHeader } from "../chrome";
import { stayRange } from "../labels";
import type { SearchParams } from "../search-form";
import { BookingPanel, type PanelOffer } from "./booking-panel";
import { EmbedResizer } from "./embed-resizer";
import { Gallery } from "./gallery";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export async function generateMetadata({ params }: { params: Promise<{ propertyId: string }> }) {
  const { propertyId } = await params;
  const [site, t] = await Promise.all([propertySite(propertyId), getTranslations("book")]);
  return { title: site?.title ?? t("title") };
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
  const [site, t, tf, ta, locale, c] = await Promise.all([
    propertySite(propertyId),
    getTranslations("book"),
    getTranslations("fees"),
    getTranslations("amenities"),
    getLocale(),
    container(),
  ]);
  if (!site) notFound();
  const { orgId, org } = site;
  const data = await asSystem(c.db.db, orgId, async (tx) => {
    const repo = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
    const [property] = await repo.storefront({ propertyId });
    if (!property) return null;
    const extras = (await repo.extras(propertyId)).filter((e) => e.active);
    const today = c.clock.today(property.timezone);
    const stay = askedStay(sp, today.toString());
    const search: PropertySearch | null = stay.q
      ? await searchProperty(c, tx, orgId, propertyId, stay.q)
      : null;
    const sheet = await priceSheet(c, tx, orgId, propertyId);
    const days = await bookingDays(c, tx, orgId, propertyId);
    const month = monthOf(sp.month, stay.q?.arrivalDate, today);
    const next = addMonths(month, 1);
    const dates: string[] = [];
    for (let d = month; d.isBefore(next); d = d.plusDays(1)) dates.push(d.toString());
    const nightly = nightlyPrices(
      await repo.searchable(propertyId, month.toString(), next.toString()),
      dates,
      stay.adults + stay.children,
    );
    return {
      property,
      extras,
      stay,
      search,
      sheet,
      days,
      today: today.toString(),
      month,
      dates,
      nightly,
    };
  });
  if (!data) notFound();
  const { property: p, extras, stay, search, sheet, days, today, month, dates, nightly } = data;
  const { adults, children, pets } = stay;
  const arrival = stay.q?.arrivalDate;
  const departure = stay.q?.departureDate;
  const embed = Boolean(sp.embed);
  const cur = p.currency;
  const policy = parsePolicy(p.policy?.cancellation);
  const compareLabel = (perNight: number) => {
    const cmp = channelComparison(Money.of(perNight, cur), p.markupBps);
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
        : arrival
          ? t("termsFreeUntil", {
              date: dayMonth(freeUntil(policy, arrival)!, locale),
            })
          : t("termsFreeDays", { days: policy.freeUntilDaysBefore });
  const offers: PanelOffer[] | null = search
    ? search.offers.map((offer) => ({
        offer,
        compare: compareLabel(Math.round(offer.roomMinor / offer.nights)),
        terms,
      }))
    : null;
  const where = addressLine({ city: p.address.city, country: p.address.country }, locale);
  const rating =
    p.reviews.count > 0 ? (p.reviews.ratingSum / p.reviews.count / 2).toFixed(2) : null;
  const facts = [
    p.sleeps ? t("sleepsCap", { count: p.sleeps }) : null,
    rating ? t("ratingLine", { rating, count: p.reviews.count }) : null,
  ].filter(Boolean);
  const query = (extra: Record<string, string>) =>
    new URLSearchParams(
      Object.entries({ ...sp, ...extra }).filter(([, v]) => typeof v === "string" && v) as [
        string,
        string,
      ][],
    ).toString();
  const stayNights =
    arrival && departure ? LocalDate.parse(arrival).daysUntil(LocalDate.parse(departure)) : 1;
  const inStay = (d: string) => Boolean(arrival && departure && d >= arrival && d < departure);
  const lead = LocalDate.parse(dates[0]!).dayOfWeek - 1;
  const monthName = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    month: "long",
    // February of the year after next is not the coming one
    ...(dates[0]!.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(`${dates[0]}T00:00:00Z`));
  const photos = p.photos.map((x) => x.storageKey);
  // too many guests, too late or too far ahead: the guest hears that, not that everything is taken
  const tooMany = p.sleeps !== null && adults + children > p.sleeps ? { count: p.sleeps } : null;
  const refused = stay.q && offers?.length === 0 && refusedByRules(days.rules, days.open, stay.q);
  const because = tooMany
    ? t("tooMany", tooMany)
    : !refused
      ? null
      : refused.why === "too_late"
        ? t("others.tooLate", { date: day(stay.q!.arrivalDate, locale) })
        : t("others.tooFar", { date: dayMonthYear(refused.opensOn, locale) });
  const { noticeDays, noticeUntil, windowMonths } = days.rules;
  const time = noticeUntil === null ? "" : hourText(noticeUntil);
  const goodToKnow = [
    p.policy
      ? t("goodCheckTimes", {
          in: p.policy.checkInTime.slice(0, 5),
          out: p.policy.checkOutTime.slice(0, 5),
        })
      : null,
    noticeDays > 0
      ? noticeUntil === null
        ? t("goodNotice", { days: noticeDays })
        : t("goodNoticeUntil", { days: noticeDays, time })
      : noticeUntil === null
        ? null
        : t("goodNoticeToday", { time }),
    windowMonths === null ? null : t("goodWindow", { months: windowMonths }),
    policy.type === "flexible"
      ? t("goodCancelFlexible", { days: policy.freeUntilDaysBefore })
      : policy.type === "first_night"
        ? t("termsFirstNight")
        : t("termsNonRefundable"),
    sheet.pricing.fees.length > 0
      ? t("goodFees", {
          fees: listed(
            sheet.pricing.fees.map((f) => feeWords(f, cur, tf, locale)),
            locale,
          ),
        })
      : null,
    p.settings.taxes.cityTaxPerPersonNightMinor > 0
      ? t("goodCityTax", {
          amount: money(p.settings.taxes.cityTaxPerPersonNightMinor, cur, locale),
        })
      : null,
    p.settings.taxes.vatBps > 0
      ? t(p.settings.taxes.vatIncluded ? "goodVatIncluded" : "goodVat", {
          percent: p.settings.taxes.vatBps / 100,
        })
      : null,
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
          photos={photos}
          seed={p.id}
          names={photos.map((_, i) =>
            t("photoOf", { title: p.title, n: i + 1, count: photos.length }),
          )}
          words={{
            photos: t("photos"),
            all: t("allPhotos", { count: photos.length }),
            next: t("photoNext"),
            back: t("photoBack"),
            close: t("photoClose"),
          }}
          enlarge={!embed}
        />
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,3fr)_380px]">
          <div className="flex flex-col gap-7">
            <div>
              {where ? <Eyebrow>{where}</Eyebrow> : null}
              <h1 className="mt-1.5 font-display text-[32px] leading-[1.05] font-extrabold tracking-[-0.025em] text-foreground sm:text-[40px]">
                {p.title}
              </h1>
              {facts.length ? (
                <p className="mt-2 text-[15px] text-muted">{facts.join(" · ")}</p>
              ) : null}
            </div>
            {p.description ? (
              <p className="max-w-[640px] text-base leading-relaxed whitespace-pre-line">
                <bdi>{p.description}</bdi>
              </p>
            ) : null}
            {p.amenities.length > 0 ? (
              <section>
                <h2 className="text-lg font-bold">{t("whatsHere")}</h2>
                <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2">
                  {p.amenities.map((a) => (
                    <li key={a} className="flex items-center gap-2 text-sm">
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-accent"
                        aria-hidden="true"
                      />
                      {amenityName(a, ta)}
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
                      <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                        ←
                      </span>{" "}
                      {t("earlier")}
                    </Link>
                  ) : null}
                  <Link
                    href={`?${query({ month: addMonths(month, 1).toString().slice(0, 7) })}`}
                    className="text-accent"
                    scroll={false}
                  >
                    {t("later")}{" "}
                    <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                      →
                    </span>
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
                      <span
                        className={cn(
                          "text-[13px] font-semibold",
                          price === null && "line-through",
                        )}
                      >
                        {n}
                      </span>
                      {price === null ? (
                        <>
                          <span aria-hidden="true" className="text-[10px]">
                            –
                          </span>
                          <span className="sr-only">{t("notOpen")}</span>
                        </>
                      ) : (
                        <span className="text-[10px]">{money(price, cur, locale)}</span>
                      )}
                    </>
                  );
                  const cls = cn(
                    "flex flex-col items-center justify-center gap-0.5 rounded-[10px] py-1.5",
                    // a night asked for and already taken is outlined, not filled: it is not theirs
                    price === null
                      ? cn("text-muted/80", picked && "ring-1 ring-accent ring-inset")
                      : picked
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-default",
                  );
                  return price === null ? (
                    <span key={d} className={cls}>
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
              {days.open.last !== null && days.open.last < dates.at(-1)! ? (
                <p className="mt-2 text-[13px] text-muted" data-testid="opens-later">
                  {t("opensLater", { date: dayMonthYear(days.open.last, locale) })}
                </p>
              ) : null}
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
          </div>
          <ClientMessages namespaces={["stayPrice"]}>
            <BookingPanel
              propertyId={propertyId}
              currency={cur}
              sp={{
                arrival: sp.arrival,
                departure: sp.departure,
                adults,
                children,
                pets,
                promo: sp.promo,
                embed: sp.embed,
              }}
              offers={offers}
              others={(search?.others ?? []).map((o) => ({
                how: t(`others.${o.how}`),
                dates: stayRange(o.arrivalDate, o.departureDate, locale),
                nights: t("forNights", { nights: o.quote.nights }),
                total: money(o.quote.totalMinor, cur, locale),
                href: `?${query({
                  arrival: o.arrivalDate,
                  departure: o.departureDate,
                  month: o.arrivalDate.slice(0, 7),
                })}`,
              }))}
              extras={extras}
              sheet={{
                taxes: sheet.taxes,
                guarantee: sheet.guarantee,
                fees: sheet.pricing.fees,
                discounts: sheet.pricing.discounts,
                // the browser needs what the plan takes and when, not what it is called
                plan: sheet.plan && {
                  ...sheet.plan,
                  name: "",
                  parts: sheet.plan.parts.map((x, i) => ({ ...x, id: String(i) })),
                },
                canCharge: sheet.canCharge,
                bookedOn: sheet.bookedOn,
              }}
              because={because}
              arrivals={{ min: days.open.first, max: days.open.last ?? undefined }}
              departures={{
                min: dayAfter(days.open.first),
                max: days.open.last ? dayAfter(days.open.last) : undefined,
              }}
              promo={search?.promo ?? null}
              promoProblem={search?.promoProblem ?? null}
              fromMinor={p.minRateMinor}
              fromCompare={p.minRateMinor !== null ? compareLabel(p.minRateMinor) : null}
              scarce={p.kind === "multi_unit"}
              error={
                sp.error
                  ? t.has(`errors.${sp.error}`)
                    ? t(`errors.${sp.error}`)
                    : t("errors.generic")
                  : stay.problem
                    ? t(`datesProblem.${stay.problem}`)
                    : null
              }
              guests={{
                adults: upTo(1, Math.max(p.sleeps ?? 12, adults)).map((count) => ({
                  value: count,
                  label: t("adultCount", { count }),
                })),
                children: upTo(0, Math.max((p.sleeps ?? 9) - 1, children)).map((count) => ({
                  value: count,
                  label: t("childCount", { count }),
                })),
              }}
              labels={{
                bookTitle: t("bookTitle"),
                bookShort: t("bookShort"),
                notThen: tooMany ? t("sleepsCap", tooMany) : t("notThen"),
                otherDates: tooMany ? t("guests") : t("otherDates"),
                forNights: t("forNights", { nights: stayNights }),
                chooseDates: t("chooseDates"),
                from: t("from"),
                night: t("night"),
                checkIn: t("checkIn"),
                checkOut: t("checkOut"),
                adults: t("adults"),
                children: t("children"),
                checkPrices: t("checkPrices"),
                update: t("update"),
                noResults: t("noResults"),
                othersLead: because ? t("others.leadShort") : t("others.lead"),
                rate: t("rate"),
                directOnly: t("directOnly"),
                left1: t("roomsLeft", { count: 1 }),
                left2: t("roomsLeft", { count: 2 }),
                extras: t("extras"),
                per_stay: t("perStayShort"),
                per_night: t("night"),
                per_person: t("perPerson"),
                pets: t("pets"),
                promo: t("promo"),
                haveCode: t("haveCode"),
                apply: t("apply"),
                book: t("bookTotal", { total: "{total}" }),
                instant: t("instant"),
                noFee: t("noFee"),
                payNow: t("payNow", { amount: "{amount}" }),
                payAtProperty: t("payAtProperty"),
              }}
            />
          </ClientMessages>
        </div>
      </SiteMain>
      <BookFooter org={org} embed={embed} />
    </>
  );
}

/** The numbers from the one to the other, both included. */
const upTo = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const dayAfter = (iso: string): string => LocalDate.parse(iso).plusDays(1).toString();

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
  const pick = /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? "")
    ? month!
    : (arrival ?? today.toString()).slice(0, 7);
  return LocalDate.parse(`${pick}-01`);
}
