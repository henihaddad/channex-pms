import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLine, icsFor } from "@pms/core";
import { asSystem, DrizzleBookingEngineRepository } from "@pms/db";
import { guestPortal, type GuestPortal } from "@pms/jobs";
import { readerLanguages } from "@/i18n/request";
import { container } from "@/server/container";
import { orgBrand, orgForBooking } from "@/server/booking-engine";
import { currentGuest } from "@/server/guest-session";
import { clock, colon, day, exactMoney } from "@/lib/format";
import { HowToPay } from "@/components/how-to-pay";
import { Photo, SiteMain } from "@/components/site";
import { AnchorButton } from "@/components/ui";
import { BookFooter, BookHeader } from "../../chrome";

export async function generateMetadata() {
  const t = await getTranslations("book");
  return { title: t("confirmedTitle") };
}

/**
 * Step 6 (spec 10 §10.2; persona: the guest who just paid): the stay, what was paid and what
 * comes next, and the way into their own page. Only the guest who booked sees the details: they
 * were let in when they booked. Anybody else with the address, or a browser that keeps no cookies
 * in a frame, sees the reference and that the mail is on its way (BE-7).
 */
export default async function ConfirmedPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<{ ref?: string; embed?: string }>;
}) {
  const { bookingId } = await params;
  const sp = await searchParams;
  const [t, locale, orgId, guest, c, reads] = await Promise.all([
    getTranslations("book"),
    getLocale(),
    orgForBooking(bookingId),
    currentGuest(),
    container(),
    readerLanguages(),
  ]);
  // "booked" is said of bookings that exist
  if (!orgId) notFound();
  const theirs = guest?.bookingId === bookingId ? guest : null;
  const [org, stay] = await Promise.all([
    orgBrand(orgId, { bookingId }),
    theirs
      ? asSystem(c.db.db, theirs.orgId, async (tx) => {
          const p = await guestPortal(c, tx, theirs.orgId, bookingId, reads);
          if (!p) return null;
          const repo = new DrizzleBookingEngineRepository(tx, theirs.orgId, c.crypto);
          const [place] = await repo.storefront({ propertyId: p.property.id });
          return { p, photo: place?.photos[0]?.storageKey ?? null };
        })
      : null,
  ]);
  const embed = Boolean(sp.embed);
  return (
    <>
      <BookHeader org={org} embed={embed} />
      <SiteMain id="main" className="max-w-[720px] py-8 sm:py-12">
        <section
          className="flex flex-col gap-5 rounded-[20px] border border-border bg-surface p-5 shadow-[0_12px_32px_rgba(20,23,22,0.06)] sm:p-8"
          data-testid="booking-confirmed"
          data-booking-id={bookingId}
        >
          <div className="flex flex-col gap-2">
            <span className="bridge-rail block h-[3px] w-10 rounded-sm" aria-hidden="true" />
            <h1 className="font-display text-[28px] leading-tight font-extrabold tracking-[-0.025em] text-foreground sm:text-[32px]">
              {t("confirmedTitle")}
            </h1>
            <p className="text-sm text-muted">
              {t("reference")}
              {colon(locale)}
              <strong className="text-foreground" data-testid="booking-reference">
                {stay?.p.reference ?? sp.ref ?? bookingId.slice(0, 8)}
              </strong>
            </p>
          </div>
          {stay ? (
            <Stay
              p={stay.p}
              photo={stay.photo}
              embed={embed}
              appUrl={c.config.NEXT_PUBLIC_APP_URL}
              now={c.clock.now().toString()}
            />
          ) : null}
          <p className="text-sm text-muted">{t("confirmedSent")}</p>
        </section>
      </SiteMain>
      <BookFooter org={org} embed={embed} />
    </>
  );
}

/** Where and when, the money, and what to do next. */
async function Stay({
  p,
  photo,
  embed,
  appUrl,
  now,
}: {
  p: GuestPortal;
  photo: string | null;
  embed: boolean;
  appUrl: string;
  now: string;
}) {
  const [t, words, tg, locale] = await Promise.all([
    getTranslations("book"),
    getTranslations("stayPrice"),
    getTranslations("guest"),
    getLocale(),
  ]);
  const cur = (minor: number) => exactMoney(minor, p.currency, locale);
  const address = addressLine(p.property.address, locale);
  const paid = p.folio.totalMinor - p.folio.balanceMinor;
  const there = p.folio.balanceMinor - p.toPay.reduce((n, x) => n + x.amountMinor, 0);
  const checkIn = clock(p.property.checkInTime);
  const checkOut = clock(p.property.checkOutTime);
  const ics = icsFor({
    bookingId: p.bookingId,
    now,
    propertyTitle: p.property.title,
    address,
    arrivalDate: p.arrivalDate,
    departureDate: p.departureDate,
    checkInTime: checkIn,
    checkOutTime: checkOut,
    reference: p.reference,
    portalUrl: `${appUrl}/guest`,
  });
  const facts = [
    [t("checkIn"), `${day(p.arrivalDate, locale)} · ${t("fromTime", { time: checkIn })}`],
    [t("checkOut"), `${day(p.departureDate, locale)} · ${t("byTime", { time: checkOut })}`],
    ...(address ? [[t("address"), address]] : []),
  ] as const;
  const money = [
    [t("total"), p.folio.totalMinor, true],
    ...(paid > 0 ? [[tg("paid"), paid, false]] : []),
    ...p.toPay.map((x) => [words("on", { date: day(x.dueOn, locale) }), x.amountMinor, false]),
    ...(there > 0 ? [[words("onSite"), there, false]] : []),
  ] as Array<[string, number, boolean]>;
  return (
    <>
      <div className="flex items-center gap-4 rounded-2xl bg-background p-3">
        <Photo
          src={photo}
          seed={p.property.id}
          alt=""
          className="h-20 w-24 shrink-0 rounded-xl sm:h-24 sm:w-32"
        />
        <div className="min-w-0">
          <strong className="block text-base text-foreground">
            <bdi>{p.property.title}</bdi>
          </strong>
          <span className="text-sm text-muted">{tg("stayNights", { count: p.nights })}</span>
        </div>
      </div>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs font-semibold text-muted">{label}</dt>
            <dd className="font-semibold text-foreground">
              <bdi>{value}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      <dl
        className="flex flex-col border-t border-border pt-3 text-sm"
        data-testid="confirmed-money"
      >
        {money.map(([label, minor, strong], i) => (
          <div
            key={i}
            className={`flex justify-between gap-4 py-1 ${strong ? "font-bold" : "text-muted"}`}
          >
            <dt>{label}</dt>
            <dd className="tabular-nums">
              <bdi dir="ltr">{cur(minor)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {p.cardKept && p.toPay.length > 0 ? (
        <p className="-mt-3 text-[13px] text-muted">{tg("cardKept")}</p>
      ) : null}
      {p.howToPay && p.toPay.length > 0 ? <HowToPay words={p.howToPay} /> : null}
      <div className="flex flex-wrap gap-2">
        <AnchorButton
          href="/guest"
          variant="primary"
          size="lg"
          data-testid="open-guest-page"
          {...(embed ? { target: "_blank", rel: "noopener" } : {})}
        >
          {t("openBooking")}
        </AnchorButton>
        <AnchorButton
          href={`data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`}
          download={`${p.reference}.ics`}
          size="lg"
        >
          {tg("addToCalendar")}
        </AnchorButton>
      </div>
      <p className="-mt-2 text-[13px] text-muted">{t("openBookingHint")}</p>
    </>
  );
}
