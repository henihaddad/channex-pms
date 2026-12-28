import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { dayIn, LocalDate, type CancellationPolicy } from "@pms/core";
import { parsePolicy } from "@pms/jobs";
import { QuoteSums } from "@/components/quote-sums";
import { Gallery } from "@/components/gallery";
import { Eyebrow } from "@/components/site";
import { LinkButton, SubmitButton } from "@/components/ui";
import { amenityName } from "@/lib/amenities";
import { day, dayInWords, longMoment, townAndCountry } from "@/lib/format";
import { container } from "@/server/container";
import { currentGuest } from "@/server/guest-session";
import { offerAt, type Offer } from "@/server/offer";
import { galleryWords, money2, stayRange } from "../../../(book)/book/labels";
import { Hero, Sheet, Shell } from "../../letter";
import { bookOfferAction } from "./offer.actions";
import { Opened } from "./opened";

type Params = { params: Promise<{ token: string }> };
type Say = (key: string, values?: Record<string, string | number>) => string;

const placeOf = ({ quote: q }: Offer): string =>
  q.multiUnit ? `${q.property} · ${q.roomType}` : q.property;

/** A link in a chat unfolds with the place and the dates; it names no guest and no search engine finds it. */
export async function generateMetadata({ params }: Params) {
  const { token } = await params;
  const [t, locale, offer, c] = await Promise.all([
    getTranslations("offer"),
    getLocale(),
    offerAt(token),
    container(),
  ]);
  const photo = offer?.place?.photos[0]?.storageKey;
  return {
    title: t("title"),
    robots: { index: false, follow: false },
    // the address is the key to the page: no other site is told it
    referrer: "same-origin" as const,
    ...(offer
      ? {
          openGraph: {
            title: `${placeOf(offer)}, ${stayRange(offer.quote.arrivalDate, offer.quote.departureDate, locale)}`,
            description: t("forYou"),
            siteName: offer.host,
            images: photo ? [new URL(photo, c.config.NEXT_PUBLIC_APP_URL).toString()] : [],
          },
        }
      : {}),
  };
}

/**
 * The page behind a quote (spec 10 §10.5b; persona: the guest who asked for a price): the place,
 * the host's own words, the dates, the price line by line, until when it is good and whether the
 * nights are kept. "Book this stay" leads to the ordinary checkout. The address stays the same
 * whatever the host changes, so this page also says what became of an offer that is over.
 */
export default async function OfferPage({ params }: Params) {
  const [{ token }, t, tb, tq, locale] = await Promise.all([
    params,
    getTranslations("offer"),
    getTranslations("book"),
    getTranslations("quotes"),
    getLocale(),
  ]);
  const offer = await offerAt(token);
  if (!offer)
    return (
      <Shell brand="OTAbridge" secure={t("secure")}>
        <Hero title={t("invalid.title")} testId="offer-invalid" />
        <Sheet>
          <p className="text-sm leading-relaxed text-muted">{t("invalid.line")}</p>
        </Sheet>
      </Shell>
    );
  const { quote: q, place, host } = offer;
  const until = longMoment(q.validUntil, q.timezone, locale);
  if (offer.standing !== "open") return <Over offer={offer} until={until} t={t} locale={locale} />;

  const cur = (minor: number) => money2(minor, q.quote.currency, locale);
  const policy = place?.policy;
  const about = place?.settings;
  const c = await container();
  const cancel = cancelLine(
    parsePolicy(policy?.cancellation ?? null),
    q.arrivalDate,
    dayIn(c.clock.now().toString(), q.timezone),
    { t, tb, date: (iso) => dayInWords(iso, locale) },
  );
  const facts = [
    q.multiUnit ? q.roomType : place?.sleeps ? tb("sleepsCap", { count: place.sleeps }) : null,
    place && place.reviews.count > 0
      ? tb("ratingLine", {
          rating: (place.reviews.ratingSum / place.reviews.count / 2).toFixed(2),
          count: place.reviews.count,
        })
      : null,
  ].filter((x) => x !== null);
  const where = place ? townAndCountry(place.address, locale) : "";
  const rows: Array<[string, string]> = [
    [
      tb("checkIn"),
      `${day(q.arrivalDate, locale)}${policy ? ` · ${tb("fromTime", { time: policy.checkInTime.slice(0, 5) })}` : ""}`,
    ],
    [
      tb("checkOut"),
      `${day(q.departureDate, locale)}${policy ? ` · ${tb("byTime", { time: policy.checkOutTime.slice(0, 5) })}` : ""}`,
    ],
    [
      tb("guests"),
      [
        tb("adultCount", { count: q.adults }),
        ...(q.children > 0 ? [tb("childCount", { count: q.children })] : []),
      ].join(", "),
    ],
  ];
  return (
    <Shell brand={host} secure={t("secure")} className="max-w-[1040px]">
      <Opened offer={token} />
      <div
        className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-[auto_1fr] lg:gap-x-8"
        data-testid="offer-open"
      >
        <div className="flex flex-col gap-5">
          <div>
            <Eyebrow>{q.guest ? t("for", { name: q.guest.name }) : t("forYou")}</Eyebrow>
            <h1 className="mt-1.5 font-display text-[32px] leading-[1.05] font-extrabold tracking-[-0.025em] text-foreground sm:text-[40px]">
              <bdi>{q.property}</bdi>
            </h1>
            <p className="mt-2 text-[15px] text-muted">
              {[where, ...facts].filter(Boolean).map((x, i) => (
                <span key={x}>
                  {i > 0 ? " · " : null}
                  <bdi>{x}</bdi>
                </span>
              ))}
            </p>
          </div>
          <Gallery
            photos={(place?.photos ?? []).map((x) => ({ id: x.id, src: x.storageKey }))}
            title={q.property}
            seed={q.propertyId}
            words={galleryWords(tb, place?.photos.length ?? 0)}
            className="h-[230px] sm:h-[340px]"
          />
          {q.words ? (
            <figure className="rounded-2xl bg-accent-soft p-5" data-testid="offer-words">
              <figcaption className="text-[13px] font-semibold text-accent-soft-foreground">
                {t("writes", { host })}
              </figcaption>
              <blockquote
                className="mt-1.5 text-[15px] leading-relaxed whitespace-pre-line text-foreground [overflow-wrap:anywhere]"
                dir="auto"
              >
                {q.words}
              </blockquote>
            </figure>
          ) : null}
        </div>
        <aside className="self-start lg:sticky lg:top-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <Sheet>
            <h2 className="text-lg font-bold">{t("yours")}</h2>
            <dl className="flex flex-col gap-2 border-b border-border pb-3.5 text-sm">
              {rows.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-muted">{label}</dt>
                  <dd className="text-end font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <QuoteSums
              quote={q.quote}
              listMinor={offer.listMinor}
              words={{
                nights: tq("sums.nights", { n: q.quote.nights }),
                included: tq("sums.included"),
                vat: tq("sums.vat"),
                cityTax: tq("sums.cityTax"),
                total: tq("sums.total"),
                insteadOf: tq("sums.insteadOf"),
                now: t("sums.now"),
                nothing: t("sums.nothing"),
                later: t("sums.later"),
              }}
              money={cur}
            />
            <form action={bookOfferAction} className="flex flex-col gap-2">
              <input type="hidden" name="offer" value={token} />
              <SubmitButton size="lg" fullWidth pendingLabel={t("booking")} testId="book-offer">
                {t("book")}
              </SubmitButton>
              <p className="text-center text-[13px] text-muted">{t("beforePaying")}</p>
            </form>
            <p
              className="rounded-control bg-default px-4 py-3 text-[13px] leading-relaxed"
              data-testid="offer-until"
              data-kept={q.hold !== null}
            >
              <strong className="font-semibold">{t("until", { when: until })}</strong>{" "}
              {t(q.hold ? "kept" : "onSale")}
            </p>
          </Sheet>
        </aside>
        <div className="flex flex-col gap-6 lg:col-start-1">
          {about?.description ? (
            <p className="max-w-[640px] text-[15px] leading-relaxed whitespace-pre-line" dir="auto">
              {about.description}
            </p>
          ) : null}
          {about && about.attributes.length > 0 ? (
            <Part title={tb("whatsHere")}>
              <ul className="grid grid-cols-2 gap-x-6 gap-y-2">
                {about.attributes.map((a) => (
                  <li key={a} className="flex items-center gap-2 text-sm">
                    <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                    <bdi>{amenityName(a, locale)}</bdi>
                  </li>
                ))}
              </ul>
            </Part>
          ) : null}
          <Part title={t("terms")}>
            <p className="text-sm leading-relaxed text-muted" data-testid="offer-terms">
              {cancel}
            </p>
          </Part>
        </div>
      </div>
    </Shell>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-lg font-bold">{title}</h2>
      {children}
    </section>
  );
}

/** What cancelling costs as things stand today: a date that has passed is no promise. */
function cancelLine(
  policy: CancellationPolicy,
  arrival: string,
  today: string,
  { t, tb, date }: { t: Say; tb: Say; date: (iso: string) => string },
): string {
  if (policy.type === "non_refundable") return `${tb("termsNonRefundable")}.`;
  if (policy.type === "first_night") return `${tb("termsFirstNight")}.`;
  const { lateFeePercent: percent, freeUntilDaysBefore } = policy;
  if (percent <= 0) return t("cancel.always");
  const fee = percent >= 100 ? tb("feeAll") : tb("feePercent", { percent });
  const free = LocalDate.parse(arrival).minusDays(freeUntilDaysBefore).toString();
  return free >= today ? t("cancel.free", { date: date(free), fee }) : t("cancel.late", { fee });
}

/** Booked, ended, taken back, or somebody else has the nights: what happened, and what now. */
async function Over({
  offer,
  until,
  t,
  locale,
}: {
  offer: Offer;
  until: string;
  t: Say;
  locale: string;
}) {
  const { quote: q, standing, host, place } = offer;
  const dates = stayRange(q.arrivalDate, q.departureDate, locale);
  const guest = standing === "accepted" ? await currentGuest() : null;
  const free = new URLSearchParams({
    arrival: q.arrivalDate,
    departure: q.departureDate,
    adults: String(q.adults),
    children: String(q.children),
  });
  return (
    <Shell brand={host} secure={t("secure")}>
      <Hero
        eyebrow={placeOf(offer)}
        title={t(`${standing}.title`)}
        line={dates}
        testId={`offer-${standing}`}
      />
      <Sheet>
        <p className="text-sm leading-relaxed" role="status">
          {t(`${standing}.line`, { host, when: until, dates })}
        </p>
        {standing === "accepted" ? (
          q.bookingId !== null && guest?.bookingId === q.bookingId ? (
            <LinkButton href="/guest" variant="secondary" className="self-start">
              {t("accepted.toStay")}
            </LinkButton>
          ) : null
        ) : place?.settings.enabled ? (
          <LinkButton
            href={`/book/${q.propertyId}?${free.toString()}`}
            variant="secondary"
            className="self-start"
            data-testid="offer-free"
          >
            {t("free")}
          </LinkButton>
        ) : null}
      </Sheet>
    </Shell>
  );
}
