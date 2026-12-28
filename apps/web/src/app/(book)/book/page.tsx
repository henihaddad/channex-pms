import Link from "@/components/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { byCharacter, channelComparison, directDiscountMinor, Money } from "@pms/core";
import { asSystem, rawRows, sql, withoutTenant } from "@pms/db";
import { searchPortfolio, type StorefrontResult } from "@pms/jobs";
import { container } from "@/server/container";
import { amenityName } from "@/lib/amenities";
import { money, nightsBetween, townAndCountry } from "@/lib/format";
import { Dots } from "@/components/dots";
import { Eyebrow, Photo, tint } from "@/components/site";
import { cn } from "@/components/ui";
import { BookFooter, BookHeader } from "./chrome";
import { discountLabel, searchLabels, stayRange, type BookT } from "./labels";
import { SearchForm } from "./search-form";
import { addressWith, searchOf, type SearchParams } from "./search-params";

export async function generateMetadata() {
  const t = await getTranslations("book");
  return { title: t("title") };
}

/**
 * Portfolio storefront (spec 10 §10.3; persona: the guest who found the place on an OTA
 * and came to book direct). The manager's brand, the hero, the search pill, one card per
 * enabled property with its nightly price for the dates (and what it costs on the OTA it
 * is listed on), then why booking direct pays. A manager with homes in several towns shows
 * them as buttons. Server-rendered for SEO; nothing loads from a third party.
 */
export default async function StorefrontPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams & { org?: string }>;
}) {
  const sp = await searchParams;
  const [t, locale] = await Promise.all([getTranslations("book"), getLocale()]);
  const c = await container();
  const orgs = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org_id: string; name: string }>(
      tx,
      // by its id, or by the short name the organization chose for its address
      sql`select distinct s.org_id, o.name from booking_engine_settings s join organization o on o.id = s.org_id where s.enabled ${sp.org ? sql`and (s.org_id::text = ${sp.org} or o.slug = ${sp.org})` : sql``} order by o.name`,
    ),
  );
  if (sp.org && !orgs.length) notFound();
  const { arrival, departure, adults, children } = searchOf(sp);
  const q =
    arrival !== null && departure !== null
      ? {
          arrivalDate: arrival,
          departureDate: departure,
          adults,
          children,
          promoCode: sp.promo ?? null,
        }
      : null;
  const attributes = ([] as string[])
    .concat(sp.attributes ?? [])
    .flatMap((a) => a.split(","))
    .filter(Boolean);
  // one search per organization, side by side: the page waits for the slowest, not the sum
  const found: StorefrontResult[] = (
    await Promise.all(
      orgs.map((o) =>
        asSystem(c.db.db, o.org_id, (tx) => searchPortfolio(c, tx, o.org_id, q, { attributes })),
      ),
    )
  ).flat();
  const allAttributes = [...new Set(found.flatMap((r) => r.property.settings.attributes))].sort(
    byCharacter,
  );
  const towns = townsOf(found);
  const town = townKey(sp.town);
  const results = town ? found.filter((r) => townKey(r.property.address.city) === town) : found;
  const toPlace = addressWith({ ...sp }, { attributes: null, town: null, error: null });
  const org = orgs.length === 1 ? { id: orgs[0]!.org_id, name: orgs[0]!.name } : null;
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
                <span className="sm:hidden">{t("heroShort")}</span>
                <span className="max-sm:hidden">{t("hero")}</span>
              </h1>
              <p className="max-w-[600px] text-[17px] leading-normal text-muted max-sm:hidden">
                {t("lead")}
              </p>
            </div>
            <SearchForm
              action="/book"
              sp={sp}
              attributes={allAttributes}
              labels={searchLabels(t)}
              locale={locale}
            />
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
                  ? t("placesFor", {
                      count: results.length,
                      range: stayRange(q.arrivalDate, q.departureDate, locale),
                    })
                  : t("places", { count: results.length })}
              </h2>
              {results.length > 0 ? (
                <p className="text-sm text-muted">
                  {q ? t("perNightFor", { nights, party }) : t("perNightFrom")}
                </p>
              ) : null}
            </div>
            {towns.length > 1 || town ? (
              <nav
                aria-label={t("towns.label")}
                className="-mt-1 flex flex-wrap gap-1.5"
                data-testid="towns"
              >
                {[{ name: t("towns.all"), key: "", count: found.length }, ...towns].map((x) => (
                  <Link
                    key={x.key}
                    href={`/book${addressWith({ ...sp }, { town: x.key ? x.name : null, error: null })}#stays`}
                    scroll={false}
                    aria-current={x.key === town ? "true" : undefined}
                    className={cn(
                      "rounded-full border px-3.5 py-2 text-[13px] font-semibold",
                      x.key === town
                        ? "border-foreground bg-foreground text-white"
                        : "border-border bg-surface text-foreground hover:bg-default",
                    )}
                  >
                    <bdi>{x.name}</bdi> <span className="font-normal opacity-70">{x.count}</span>
                  </Link>
                ))}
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
                    href={`/book/${r.property.id}${toPlace === "?" ? "" : toPlace}`}
                    t={t}
                    locale={locale}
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

const townKey = (name: string | undefined): string => (name ?? "").trim().toLowerCase();

/** The towns these places are in, the one with the most places first. */
function townsOf(found: StorefrontResult[]): Array<{ key: string; name: string; count: number }> {
  const towns = new Map<string, { key: string; name: string; count: number }>();
  for (const { property } of found) {
    const key = townKey(property.address.city);
    if (!key) continue;
    const town = towns.get(key) ?? { key, name: property.address.city!.trim(), count: 0 };
    town.count++;
    towns.set(key, town);
  }
  return [...towns.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** One place: photo with its badge, title and rating, where and who it sleeps, the nightly price. */
function PlaceCard({
  r,
  href,
  tone,
  t,
  locale,
  priority,
}: {
  r: StorefrontResult;
  href: string;
  tone: string;
  t: BookT;
  locale: string;
  /** The first card: its photo is the page's largest paint. */
  priority?: boolean;
}) {
  const p = r.property;
  // what a night costs before the discount is what the channels start from as well
  const listNight = r.from ? Math.round(r.from.roomMinor / r.from.nights) : p.minRateMinor;
  const perNight = r.from
    ? Math.round(
        (r.from.roomMinor - directDiscountMinor(r.from.roomMinor, r.direct)) / r.from.nights,
      )
    : listNight;
  const compare =
    listNight !== null
      ? channelComparison(
          Money.of(listNight, p.currency),
          p.pricing,
          p.listedOn,
          r.from?.nights ?? 1,
        )
      : null;
  const badge = r.from?.directOnly
    ? { text: t("directOnly"), cls: "bg-accent text-white" }
    : r.from && p.kind === "multi_unit" && r.from.available <= 2
      ? { text: t("roomsLeft", { count: r.from.available }), cls: "bg-surface text-foreground" }
      : p.settings.attributes[0]
        ? { text: amenityName(p.settings.attributes[0], locale), cls: "bg-foreground text-white" }
        : null;
  const facts = [
    townAndCountry(p.address, locale),
    p.sleeps ? t("sleeps", { count: p.sleeps }) : null,
  ].filter(Boolean);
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
          <h3 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">
            <bdi>{p.title}</bdi>
          </h3>
          {p.reviews.count > 0 ? (
            <span className="text-[13px] whitespace-nowrap text-muted">
              ★ {(p.reviews.ratingSum / p.reviews.count / 2).toFixed(1)} · {p.reviews.count}
            </span>
          ) : null}
        </div>
        {facts.length ? (
          <p className="text-[13px] text-muted">
            <Dots parts={facts} />
          </p>
        ) : null}
        <p className="mt-1.5 text-[15px]">
          {perNight === null ? (
            <span className="text-muted">{t("chooseDates")}</span>
          ) : (
            <>
              {r.from ? null : <span className="text-muted">{t("from")} </span>}
              <strong className="text-[19px] font-extrabold tracking-[-0.01em]">
                {money(perNight, p.currency, locale)}
              </strong>{" "}
              <span className="text-muted">/ {t("night")}</span>
            </>
          )}
        </p>
        {r.direct || compare ? (
          <p className="flex flex-wrap gap-x-2.5 gap-y-1 text-[13px]">
            {r.direct ? (
              <span className="font-semibold text-accent" data-testid="card-discount">
                {discountLabel(t, r.direct, locale)}
              </span>
            ) : null}
            {compare ? (
              <span className="text-muted" data-testid="card-compare">
                {t("onChannel", {
                  price: money(compare.price.minor, p.currency, locale),
                  channel: t(`channel.${compare.channel}`),
                })}
              </span>
            ) : null}
          </p>
        ) : null}
      </div>
    </Link>
  );
}
