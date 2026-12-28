import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import {
  addressLine,
  amenityId,
  channelComparison,
  distinctAmenities,
  drawOf,
  Money,
  OTA_CHANNELS,
  tellingAmenities,
  type ChannelKey,
} from "@pms/core";
import { asSystem, placeColour, rawRows, sql, withoutTenant } from "@pms/db";
import { searchPortfolio, type StorefrontResult } from "@pms/jobs";
import { container } from "@/server/container";
import { cn } from "@/components/ui";
import { amenityName } from "@/lib/amenities";
import { money, nightsBetween } from "@/lib/format";
import { discountLabel } from "@/lib/stay-price";
import { Eyebrow, Photo, tint } from "@/components/site";
import { BookFooter, BookHeader } from "./chrome";
import { searchLabels, stayRange } from "./labels";
import { askedStay } from "./asked";
import { SearchForm, wanted, type SearchParams } from "./search-form";

export async function generateMetadata() {
  const t = await getTranslations("book");
  return { title: t("title") };
}

/**
 * Portfolio storefront (spec 10 §10.3; persona: the guest who found the place on an OTA
 * and came to book direct). The manager's brand, the hero, the search pill, one card per
 * enabled property with its nightly price for the dates (and what it costs on the OTA it
 * is listed on), then why booking direct pays. Server-rendered for SEO; nothing loads
 * from a third party.
 */
export default async function StorefrontPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams & { org?: string }>;
}) {
  const sp = await searchParams;
  const [t, words, ta, locale] = await Promise.all([
    getTranslations("book"),
    getTranslations("stayPrice"),
    getTranslations("amenities"),
    getLocale(),
  ]);
  const c = await container();
  const orgs = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; name: string; colour: string | null }>(
      tx,
      sql`select distinct s.org_id, o.name, ${placeColour(sql`null::uuid`, sql`o.id`)} as colour from booking_engine_settings s join organization o on o.id = s.org_id where s.enabled ${sp.org ? sql`and s.org_id = ${sp.org}` : sql``} order by o.name`,
    ),
  );
  // the places may lie in several time zones: a day is over here once it is over everywhere
  const { q, adults, children, problem } = askedStay(sp, c.clock.today("Etc/GMT+12").toString());
  // one search per organization, side by side: the page waits for the slowest, not the sum
  const answers: StorefrontResult[] = (
    await Promise.all(
      orgs.map((o) => asSystem(c.db.db, o.org_id, (tx) => searchPortfolio(c, tx, o.org_id, q))),
    )
  ).flat();
  // other dates are for when nobody has a place on the ones asked for
  const free = answers.filter((r) => r.instead === null);
  const found = free.length > 0 ? free : answers;
  // the choices come from everything that is free, so that one filter never hides the others
  const telling = tellingAmenities(found.map((r) => r.property.amenities));
  const asked = wanted(sp);
  const has = (r: StorefrontResult, amenity: string) =>
    r.property.amenities.some((a) => amenityId(a) === amenityId(amenity));
  const townOf = (r: StorefrontResult) => r.property.address.city?.trim() ?? "";
  const towns = [...new Set(found.map(townOf).filter(Boolean))]
    .map((name) => ({ name, count: found.filter((r) => townOf(r) === name).length }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const town = towns.some((x) => x.name === sp.town) ? sp.town : undefined;
  const results = found.filter(
    (r) => (!town || townOf(r) === town) && asked.every((a) => has(r, a)),
  );
  const kept = (drop: string[]) =>
    new URLSearchParams(
      Object.entries(sp).flatMap(([k, v]) =>
        drop.includes(k) ? [] : [v ?? []].flat().map((x) => [k, x] as [string, string]),
      ),
    );
  const elsewhen = found.length > 0 && found[0]!.instead !== null;
  /** The way to a place, with the dates its price is for. */
  const on = (r: StorefrontResult) => {
    const next = kept(["with", "attributes", "town", "error"]);
    if (r.instead) {
      next.set("arrival", r.instead.arrivalDate);
      next.set("departure", r.instead.departureDate);
    }
    return next;
  };
  const inTown = (name: string | null) => {
    const next = kept(["town", "error"]);
    if (name) next.set("town", name);
    return `/book?${next.toString()}#stays`;
  };
  // "the best price is here" is said only where a channel really shows the same nights for more
  const dearer = OTA_CHANNELS.map((channel) => ({
    channel,
    places: found.filter((r) => comparisonOf(r)?.channel === channel).length,
  })).reduce((a, b) => (b.places > a.places ? b : a), { channel: null, places: 0 } as {
    channel: ChannelKey | null;
    places: number;
  }).channel;
  const [only] = orgs;
  const org =
    only && orgs.length === 1 ? { id: only.org_id, name: only.name, colour: only.colour } : null;
  const embed = Boolean(sp.embed);
  const nights = q ? nightsBetween(q.arrivalDate, q.departureDate) : 0;
  const party = [
    t("adultCount", { count: adults }),
    ...(children ? [t("childCount", { count: children })] : []),
  ].join(", ");
  return (
    <>
      <BookHeader org={org} embed={embed} />
      <main id="main" className="flex flex-col">
        <div className="px-4 sm:px-6">
          <div className="mx-auto flex max-w-[1200px] flex-col gap-7 pt-10 pb-8 sm:pt-14">
            <div className="flex max-w-[760px] flex-col gap-2.5" id="top">
              <Eyebrow>{t("eyebrow")}</Eyebrow>
              <h1 className="font-display text-[34px] leading-[1.04] font-extrabold tracking-[-0.025em] text-foreground sm:text-[52px] sm:leading-[1.02]">
                {dearer ? (
                  <>
                    <span className="sm:hidden">{t("heroCheaperShort")}</span>
                    <span className="max-sm:hidden">
                      {t("heroCheaper", { channel: t(`channel.${dearer}`) })}
                    </span>
                  </>
                ) : (
                  t("hero")
                )}
              </h1>
              <p className="max-w-[600px] text-[17px] leading-normal text-muted max-sm:hidden">
                {t("lead")}
              </p>
            </div>
            <SearchForm
              action="/book"
              sp={sp}
              filters={distinctAmenities([...telling, ...asked]).map((a) => ({
                value: a,
                label: amenityName(a, ta),
                picked: asked.some((x) => amenityId(x) === amenityId(a)),
              }))}
              labels={searchLabels(t)}
            />
            {problem ? (
              <p
                role="status"
                className="text-sm font-semibold text-danger"
                data-testid="dates-problem"
              >
                {t(`datesProblem.${problem}`)}
              </p>
            ) : null}
          </div>
        </div>
        <section id="stays" aria-labelledby="results-title" className="px-4 pb-14 sm:px-6">
          <div className="mx-auto flex max-w-[1200px] flex-col gap-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2
                id="results-title"
                className="font-display text-[22px] font-bold tracking-[-0.02em] text-foreground sm:text-[26px]"
              >
                {q
                  ? t(elsewhen ? "noneFor" : "placesFor", {
                      count: results.length,
                      range: stayRange(q.arrivalDate, q.departureDate, locale),
                    })
                  : t("places", { count: results.length })}
              </h2>
              {results.length > 0 ? (
                <p className="text-sm text-muted">
                  {elsewhen
                    ? t("nearestDates")
                    : q
                      ? t("wholePriceFor", { nights, party })
                      : t("perNightFrom")}
                </p>
              ) : null}
            </div>
            {towns.length > 1 ? (
              <nav aria-label={t("where")} data-testid="towns">
                <ul className="flex flex-wrap gap-2 text-[13px] font-semibold">
                  {[{ name: null, count: found.length }, ...towns].map((x) => {
                    const here = (x.name ?? undefined) === town;
                    return (
                      <li key={x.name ?? ""}>
                        <Link
                          href={inTown(x.name)}
                          scroll={false}
                          aria-current={here ? "true" : undefined}
                          className={cn(
                            "inline-flex min-h-8.5 items-center gap-1.5 rounded-full border px-3.5 pointer-coarse:min-h-11",
                            here
                              ? "border-foreground bg-foreground text-white"
                              : "border-border bg-surface text-foreground hover:bg-default",
                          )}
                        >
                          <bdi>{x.name ?? t("everywhere")}</bdi>
                          <span className={here ? "text-white/70" : "text-muted"}>{x.count}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            ) : null}
            {results.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-border bg-surface px-5 py-8 text-center text-sm text-muted">
                {q ? t("noResults") : t("noPlaces")}
              </p>
            ) : null}
            <ul
              className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-5"
              data-testid="storefront-results"
            >
              {results.map((r, i) => (
                <li key={r.property.id} data-testid="storefront-card">
                  <PlaceCard
                    r={r}
                    tone={tint(String(i))}
                    href={`/book/${r.property.id}?${on(r).toString()}`}
                    t={t}
                    words={words}
                    locale={locale}
                    special={drawOf(r.property.amenities, telling)}
                    amenity={ta}
                    priority={i === 0}
                  />
                </li>
              ))}
            </ul>
          </div>
        </section>
        {embed ? null : (
          <section id="why" className="bg-foreground px-4 py-14 text-white sm:px-6">
            <div className="mx-auto grid max-w-[1200px] grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-7">
              <div className="col-span-full max-w-[560px]">
                <h2 className="mb-2 font-display text-[30px] font-bold tracking-[-0.02em]">
                  {t("whyDirect")}
                </h2>
                <p className="text-[15px] leading-normal text-rail-foreground">{t("whyLead")}</p>
              </div>
              {(["why1", "why2", "why3"] as const).map((k) => (
                <div key={k} className="flex flex-col gap-2">
                  <span className="bridge-rail block h-[3px] w-9 rounded-sm" aria-hidden="true" />
                  <h3 className="text-base font-bold">{t(`${k}Title`)}</h3>
                  <p className="text-sm leading-normal text-rail-foreground">{t(`${k}Body`)}</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
      <BookFooter org={org} embed={embed} />
    </>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"book">>>;

/** The nights on their own, as a channel shows them: the fees are each channel's own. */
const nightsOf = (r: StorefrontResult): number | null =>
  r.quote ? r.quote.roomMinor : r.property.minRateMinor;

/** What the same nights cost where the guest found the place, on the channel that adds most. */
function comparisonOf(r: StorefrontResult) {
  const minor = nightsOf(r);
  return minor === null
    ? null
    : channelComparison(Money.of(minor, r.property.currency), r.property.markupBps);
}

/**
 * One place: photo with its badge, title and rating, where and who it sleeps, and the price.
 * With dates it is the whole price of the stay, fees and taxes in it (BE-1): the figure on the
 * card is the figure at the end of the checkout.
 */
function PlaceCard({
  r,
  href,
  tone,
  t,
  words,
  locale,
  special,
  amenity,
  priority,
}: {
  r: StorefrontResult;
  href: string;
  tone: string;
  t: T;
  words: Awaited<ReturnType<typeof getTranslations<"stayPrice">>>;
  locale: string;
  special: string | undefined;
  amenity: Awaited<ReturnType<typeof getTranslations<"amenities">>>;
  /** The first card: its photo is the page's largest paint. */
  priority?: boolean;
}) {
  const p = r.property;
  const q = r.quote;
  const nightsMinor = nightsOf(r);
  const compare = comparisonOf(r);
  const saved = q && compare ? compare.price.minor - (q.roomMinor - q.discountMinor) : 0;
  const badge = r.from?.directOnly
    ? { text: t("directOnly"), cls: "bg-accent text-accent-foreground" }
    : r.from && p.kind === "multi_unit" && r.from.available <= 2
      ? { text: t("roomsLeft", { count: r.from.available }), cls: "bg-surface text-foreground" }
      : special
        ? { text: amenityName(special, amenity), cls: "bg-foreground text-white" }
        : null;
  const where = addressLine({ city: p.address.city, country: p.address.country }, locale);
  const facts = [where, p.sleeps ? t("sleeps", { count: p.sleeps }) : null].filter(Boolean);
  return (
    <Link
      href={href}
      className="group flex h-full flex-col overflow-hidden rounded-[18px] border border-border bg-surface transition-shadow hover:shadow-[0_12px_32px_rgba(20,23,22,0.08)]"
    >
      <Photo
        src={p.photos[0]?.storageKey}
        seed={p.id}
        tone={tone}
        alt=""
        priority={priority}
        className="aspect-[4/3] max-sm:aspect-[16/9]"
      >
        {badge ? (
          <span
            className={`absolute start-3 top-3 rounded-full px-2.5 py-1 text-xs font-semibold ${badge.cls}`}
          >
            {badge.text}
          </span>
        ) : null}
      </Photo>
      <div className="flex flex-col gap-2 px-[18px] pt-4 pb-[18px]">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">{p.title}</h3>
          {p.reviews.count > 0 ? (
            <span className="text-[13px] whitespace-nowrap text-muted">
              ★ {(p.reviews.ratingSum / p.reviews.count / 2).toFixed(1)} · {p.reviews.count}
            </span>
          ) : null}
        </div>
        {facts.length ? <p className="text-[13px] text-muted">{facts.join(" · ")}</p> : null}
        <div className="mt-1.5 text-[15px]">
          {q ? (
            <>
              {r.instead ? (
                <p className="mb-0.5 font-semibold text-accent" data-testid="other-date">
                  {stayRange(r.instead.arrivalDate, r.instead.departureDate, locale)}
                </p>
              ) : null}
              <p>
                <strong
                  className="text-[19px] font-extrabold tracking-[-0.01em]"
                  data-testid="card-total"
                >
                  {money(q.totalMinor, p.currency, locale)}
                </strong>{" "}
                <span className="text-muted">{t("forNights", { nights: q.nights })}</span>
              </p>
              <p className="mt-0.5 text-[13px] text-muted">
                {[
                  q.feesMinor + q.cityTaxMinor + q.vatMinor > 0 ? t("allIn") : null,
                  q.discount ? discountLabel(q.discount, words, locale) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {compare && saved > 0 ? (
                <p className="mt-2 inline-flex rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent-soft-foreground">
                  {t("lessThan", {
                    amount: money(saved, p.currency, locale),
                    channel: t(`channel.${compare.channel}`),
                  })}
                </p>
              ) : null}
            </>
          ) : nightsMinor === null ? (
            <p className="text-muted">{t("chooseDates")}</p>
          ) : (
            <p>
              <span className="text-muted">{t("from")} </span>
              <strong className="text-[19px] font-extrabold tracking-[-0.01em]">
                {money(nightsMinor, p.currency, locale)}
              </strong>{" "}
              <span className="text-muted">/ {t("night")}</span>
              {compare ? (
                <span
                  className="ms-1.5 text-[13px] text-muted line-through"
                  title={t("onChannel", {
                    price: money(compare.price.minor, p.currency, locale),
                    channel: t(`channel.${compare.channel}`),
                  })}
                >
                  {money(compare.price.minor, p.currency, locale)}
                </span>
              ) : null}
            </p>
          )}
        </div>
      </div>
    </Link>
  );
}
