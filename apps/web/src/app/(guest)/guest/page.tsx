import type React from "react";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLine, freeUntil, icsFor, isRoomNumber, type Spot } from "@pms/core";
import { asSystem, DrizzleReservationRepository } from "@pms/db";
import { guestPortal, takesPayments, type GuestAccess } from "@pms/jobs";
import { readerLanguages } from "@/i18n/request";
import { container } from "@/server/container";
import { orgBrand } from "@/server/booking-engine";
import { currentGuest } from "@/server/guest-session";
import {
  asWritten,
  channelLabel,
  clock,
  colon,
  dateThere,
  day,
  daysFrom,
  exactMoney,
  money,
  oneStop,
  written,
} from "@/lib/format";
import { depositSentence } from "@/lib/deposit-words";
import { chargeLabel } from "@/lib/stay-price";
import { HowToPay } from "@/components/how-to-pay";
import { LinkedText } from "@/components/linked-text";
import { Logo } from "@/components/logo";
import { Brand, HostColour, SiteFooter, SiteHeader, SiteMain } from "@/components/site";
import { Alert, cn, Input, SubmitButton, Textarea } from "@/components/ui";
import {
  addExtraAction,
  cancelBookingAction,
  leaveDepositAction,
  payNowAction,
  savePreCheckinAction,
  sendGuestMessageAction,
} from "./guest.actions";

/** A white card of the portal grid. */
function Tile({
  title,
  children,
  className,
  ...rest
}: { title?: React.ReactNode; children: React.ReactNode; className?: string } & Omit<
  React.ComponentProps<"section">,
  "title"
>) {
  return (
    <section
      className={cn(
        "flex flex-col gap-2 rounded-2xl border border-border bg-surface p-[18px]",
        className,
      )}
      {...rest}
    >
      {title ? <h2 className="text-base font-bold text-foreground">{title}</h2> : null}
      {children}
    </section>
  );
}

/** "Thu 13 Nov, 15:00" in the property's own time zone and the guest's language, from an instant. */
const localWhen = (iso: string, timeZone: string, locale: string): string =>
  written(
    new Date(iso),
    {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone,
    },
    locale,
  );

/**
 * How this guest gets in, from the day before (GUIDE-2): the code of every door they pass, or that
 * somebody waits for them, and the host's own words on where to go. Gone once the stay is over.
 */
function WayIn({
  access: a,
  timezone,
  locale,
  t,
}: {
  access: GuestAccess;
  timezone: string;
  locale: string;
  t: (key: string, values?: Record<string, string>) => string;
}) {
  if (a.state === "over") return null;
  const small = "text-xs leading-relaxed text-rail-foreground";
  return (
    <div
      className="flex w-full flex-col gap-2 rounded-2xl bg-white/[0.06] p-[18px] sm:w-[300px]"
      data-testid="guest-access"
      data-state={a.state}
    >
      <h2 className="text-[13px] font-normal text-rail-foreground">{t("access")}</h2>
      {a.state === "none" ? (
        <span className={small}>{t("accessNone")}</span>
      ) : a.state === "revealed" ? (
        <>
          {a.met ? (
            <strong className="font-display text-xl leading-tight font-bold text-accent-soft">
              {t("accessMet")}
            </strong>
          ) : (
            <ul className="flex flex-col gap-2">
              {a.codes.map((c) => (
                <li key={`${c.room ?? ""}${c.code}`} className="flex flex-col">
                  {a.codes.length > 1 || c.opens === "key_box" ? (
                    <bdi className="text-xs font-semibold text-white">
                      {c.room === null
                        ? t(c.opens === "key_box" ? "keyBox" : "frontDoor")
                        : isRoomNumber(c.room)
                          ? t("roomNo", { room: c.room })
                          : c.room}
                    </bdi>
                  ) : null}
                  <code
                    dir="ltr"
                    className="font-display text-[28px] font-bold tracking-[0.2em] wrap-anywhere text-accent-soft rtl:text-end"
                    data-testid="door-code"
                  >
                    {c.code}
                  </code>
                </li>
              ))}
            </ul>
          )}
          {a.note ? (
            <p className="text-[13px] leading-relaxed whitespace-pre-line text-white" dir="auto">
              {a.note}
            </p>
          ) : null}
          {a.met ? null : (
            <span className={small}>
              {t("accessValid", {
                from: localWhen(a.validFrom, timezone, locale),
                to: localWhen(a.validTo, timezone, locale),
              })}
            </span>
          )}
        </>
      ) : (
        <>
          {a.met ? null : (
            <span
              className="font-display text-[26px] tracking-[0.35em] text-accent-soft"
              aria-hidden="true"
            >
              ••••
            </span>
          )}
          <span className={small}>
            {a.state === "waiting"
              ? t("accessWaiting")
              : t(a.met ? "accessMetHidden" : "accessHidden", {
                  when: localWhen(a.opensAt, timezone, locale),
                })}
          </span>
        </>
      )}
    </div>
  );
}

/** Where the place is on OpenStreetMap: the spot the host marked, else a search for the address. */
const mapLink = (address: string, spot: Spot | null): string =>
  spot
    ? `https://www.openstreetmap.org/?${new URLSearchParams({ mlat: spot.lat, mlon: spot.lng })}#map=17/${spot.lat}/${spot.lng}`
    : `https://www.openstreetmap.org/search?${new URLSearchParams({ query: address })}`;

const pill =
  "inline-flex h-10 items-center justify-center rounded-full border px-4 text-sm font-semibold transition-colors";

export async function generateMetadata() {
  const t = await getTranslations("guest");
  return { title: t("title") };
}

/**
 * The guest portal (spec 10 §10.6; persona: the guest before and during the stay): a
 * greeting that counts down to arrival, the door code at its window, the guide written
 * for the place, pre-check-in, the bill with extras and cancellation, and the thread
 * with the host. The same page reads as a single column on a phone.
 */
export default async function GuestPortalPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string; cancel?: string }>;
}) {
  const sp = await searchParams;
  if (sp.token) redirect(`/api/v1/guest/enter?token=${encodeURIComponent(sp.token)}`);
  const [t, tg, td, words, sent, locale] = await Promise.all([
    getTranslations("guest"),
    getTranslations("guides"),
    getTranslations("deposit"),
    getTranslations("stayPrice"),
    getTranslations("inbox.file"),
    getLocale(),
  ]);
  const guest = await currentGuest();
  if (!guest)
    return (
      <>
        <SiteHeader brand={<Logo size={30} />} />
        <SiteMain id="main" className="max-w-[640px] py-12">
          <Tile title={<span className="font-display text-2xl">{t("title")}</span>}>
            <p className="text-sm text-muted" data-testid="guest-link-required">
              {sp.error ? t("linkInvalid") : t("linkRequired")}
            </p>
          </Tile>
        </SiteMain>
      </>
    );
  const [c, reads] = await Promise.all([container(), readerLanguages()]);
  const [{ p, asked }, org] = await Promise.all([
    asSystem(c.db.db, guest.orgId, async (tx) => ({
      p: await guestPortal(c, tx, guest.orgId, guest.bookingId, reads),
      asked: (
        await new DrizzleReservationRepository(tx, guest.orgId, c.crypto).wishesOf([
          guest.bookingId,
        ])
      ).get(guest.bookingId),
    })),
    orgBrand(guest.orgId, { bookingId: guest.bookingId }),
  ]);
  if (!p) redirect("/guest?error=invalid");
  const cur = p.currency;
  const today = c.clock.today(p.property.timezone).toString();
  const there = (iso: string) => day(dateThere(iso, p.property.timezone), locale);
  const until = daysFrom(today, p.arrivalDate);
  const first = p.guestName.split(" ")[0] || p.guestName;
  const host = org.name;
  const cancelled = p.status === "cancelled";
  const greeting = cancelled
    ? t("greetCancelled", { name: first })
    : until > 1
      ? t("greetDays", { name: first, days: until })
      : until === 1
        ? t("greetTomorrow", { name: first })
        : until === 0
          ? t("greetToday", { name: first })
          : today < p.departureDate
            ? oneStop(t("greetStaying", { name: first, date: day(p.departureDate, locale) }))
            : t("greetAfter", { name: first });
  // who has arrived is only asked for the names that are missing, who has left for nothing
  const arrived = until < 0;
  const asksForForm =
    !cancelled && (!arrived || (today < p.departureDate && p.preCheckin.completedAt === null));
  // they said it once already, when they booked: they need not say it again
  const askedBefore = asked?.booking ?? [];
  const address = addressLine(p.property.address, locale);
  const ics = icsFor({
    bookingId: p.bookingId,
    now: c.clock.now().toString(),
    propertyTitle: p.property.title,
    address,
    arrivalDate: p.arrivalDate,
    departureDate: p.departureDate,
    checkInTime: clock(p.property.checkInTime),
    checkOutTime: clock(p.property.checkOutTime),
    reference: p.reference,
    portalUrl: `${c.config.NEXT_PUBLIC_APP_URL}/guest`,
  });
  const through = p.folio.paidThrough;
  // the nights are on the bill unless a channel took them, or the stay is off
  const nightsHere = !cancelled && through === null;
  const paid = p.folio.totalMinor - p.folio.balanceMinor;
  const online = takesPayments(c.payments);
  const lastFree = freeUntil(p.cancellation.policy, p.arrivalDate);
  const city = p.property.address.city;
  return (
    <>
      <HostColour colour={org.colour} />
      <SiteHeader brand={<Brand name={org.name} />}>
        <span className="text-[13px] text-muted">
          {t("yourStay")} · <strong className="font-semibold text-foreground">{p.reference}</strong>
        </span>
      </SiteHeader>
      <SiteMain id="main" className="flex max-w-[1088px] flex-col gap-4 pt-6 pb-12 sm:pt-8">
        <div className="flex flex-col gap-4" data-testid="guest-stay" data-status={p.status}>
          {/* the stay, the countdown and the door code */}
          <section className="relative flex flex-wrap items-start justify-between gap-6 overflow-hidden rounded-[20px] bg-foreground p-5 text-white sm:p-8">
            <div className="bridge-rail absolute inset-x-0 top-0 h-[3px]" aria-hidden="true" />
            <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-2">
              <p className="text-xs font-semibold tracking-[0.08em] text-accent-soft uppercase">
                {[p.property.title, city].filter(Boolean).join(" · ")}
              </p>
              <h1 className="font-display text-[26px] leading-tight font-extrabold tracking-[-0.025em] sm:text-[34px]">
                {greeting}
              </h1>
              <p className="text-sm text-rail-foreground sm:text-[15px]">
                {t("stayLine", {
                  arrival: day(p.arrivalDate, locale),
                  in: clock(p.property.checkInTime),
                  departure: day(p.departureDate, locale),
                  out: clock(p.property.checkOutTime),
                  nights: p.nights,
                })}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href="#messages"
                  className={cn(pill, "border-white bg-white text-foreground hover:bg-white/90")}
                >
                  {t("messageHost", { host })}
                </a>
                {p.hostPhone ? (
                  <a
                    href={`tel:${p.hostPhone.replace(/[^\d+]/g, "")}`}
                    className={cn(pill, "border-white/25 text-white hover:bg-white/10")}
                    data-testid="call-host"
                  >
                    {/* one box inside the flex row, or the space before the number is lost */}
                    <span>
                      {t.rich("callHost", {
                        phone: p.hostPhone,
                        n: (number) => <bdi dir="ltr">{number}</bdi>,
                      })}
                    </span>
                  </a>
                ) : null}
                {!cancelled && (address || p.property.spot) ? (
                  <a
                    href={mapLink(address, p.property.spot)}
                    rel="noopener noreferrer"
                    target="_blank"
                    className={cn(pill, "border-white/25 text-white hover:bg-white/10")}
                  >
                    {t("directions")}
                  </a>
                ) : null}
                {cancelled ? null : (
                  <a
                    href={`data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`}
                    download={`${p.reference}.ics`}
                    className={cn(
                      pill,
                      "border-white/25 text-white hover:bg-white/10 max-sm:hidden",
                    )}
                  >
                    {t("addToCalendar")}
                  </a>
                )}
              </div>
            </div>
            <WayIn access={p.access} timezone={p.property.timezone} locale={locale} t={t} />
          </section>

          {/* before you arrive, then the guide the manager wrote */}
          <div className="grid gap-4 empty:hidden md:grid-cols-2 lg:grid-cols-3">
            {asksForForm ? (
              <Tile
                title={t(arrived ? "whoStays" : "beforeArrive")}
                className={
                  p.preCheckin.completedAt ? undefined : "border-warning/40 bg-warning-soft/60"
                }
              >
                {p.preCheckin.completedAt ? (
                  <p
                    className="text-[13px] text-success-soft-foreground"
                    data-testid="precheckin-done"
                  >
                    {t("preCheckinDone", { time: there(p.preCheckin.completedAt) })}
                  </p>
                ) : (
                  <p className="text-[13px] text-muted">
                    {t(arrived ? "whoStaysHint" : "preCheckinHint")}
                  </p>
                )}
                <form action={savePreCheckinAction} className="mt-1 flex flex-col gap-2">
                  {arrived ? null : (
                    <label className="flex flex-col gap-1 text-xs font-semibold">
                      {t("arrivalTime")}
                      <Input
                        id="arrivalTime"
                        name="arrivalTime"
                        type="time"
                        defaultValue={p.preCheckin.arrivalTime ?? ""}
                        className="h-9"
                      />
                    </label>
                  )}
                  {askedBefore.length > 0 ? (
                    <p className="text-[13px] wrap-anywhere text-muted" data-testid="asked-before">
                      {t("askedWhenBooking", { list: asWritten(askedBefore, locale) })}
                    </p>
                  ) : null}
                  <label className="flex flex-col gap-1 text-xs font-semibold">
                    {t("preferences")}
                    <Textarea
                      id="preferences"
                      name="preferences"
                      rows={2}
                      maxLength={2000}
                      className="font-normal"
                      placeholder={t("preferencesHint")}
                      defaultValue={p.preCheckin.preferences ?? ""}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-semibold">
                    {t("guests")}
                    <Textarea
                      id="guests"
                      name="guests"
                      rows={2}
                      className="font-normal"
                      defaultValue={p.preCheckin.guests
                        .map((g) => `${g.name} ${g.surname}`)
                        .join("\n")}
                    />
                  </label>
                  <SubmitButton
                    size="sm"
                    className="self-start"
                    testId="save-precheckin"
                    pendingLabel={t("saving")}
                  >
                    {t("savePreCheckin")}
                  </SubmitButton>
                </form>
              </Tile>
            ) : null}
            {p.guide.map((section) => (
              <Tile
                key={section.kind}
                title={section.heading ?? tg(`sections.${section.kind}`)}
                data-testid="guest-guide"
              >
                {Object.entries(section.fields).map(([field, value]) => (
                  <p key={field} className="text-[13px]">
                    <span className="text-muted">
                      {tg(`fields.${section.kind}_${field}`) + colon(locale)}
                    </span>
                    <code className="rounded bg-background px-1.5 py-0.5">{value}</code>
                  </p>
                ))}
                {section.body ? (
                  <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted">
                    <bdi>
                      <LinkedText>{section.body}</LinkedText>
                    </bdi>
                  </p>
                ) : null}
              </Tile>
            ))}
            {p.property.houseManual ? (
              <Tile title={t("houseManual")}>
                <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted">
                  <bdi>
                    <LinkedText>{p.property.houseManual}</LinkedText>
                  </bdi>
                </p>
              </Tile>
            ) : null}
            {cancelled || p.guide.some((section) => section.kind === "departure") ? null : (
              <Tile title={t("checkOutTitle")}>
                <p className="text-[13px] leading-relaxed text-muted">
                  {t("checkOutLine", {
                    date: day(p.departureDate, locale),
                    time: clock(p.property.checkOutTime),
                  })}
                </p>
              </Tile>
            )}
          </div>

          {/* the bill and the conversation */}
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Tile title={t("yourBooking")} className="p-5">
              {through ? (
                <p className="text-[13px] text-muted" data-testid="guest-paid-through">
                  {t("paidThrough", { channel: channelLabel(through) })}
                </p>
              ) : null}
              <table className="w-full text-sm" data-testid="guest-folio">
                <tbody>
                  {nightsHere ? (
                    <tr>
                      <td className="py-1.5">{t("stayNights", { count: p.nights })}</td>
                      <td className="py-1.5 text-end tabular-nums">
                        {exactMoney(p.totalMinor, cur, locale)}
                      </td>
                    </tr>
                  ) : null}
                  {p.folio.lines.map((l, i) => (
                    <tr key={i} data-kind={l.kind}>
                      <td className="py-1.5">{chargeLabel(l, cur, words, locale)}</td>
                      <td className="py-1.5 text-end tabular-nums">
                        {exactMoney(l.amountMinor, cur, locale)}
                      </td>
                    </tr>
                  ))}
                  {nightsHere || p.folio.lines.length > 0 ? (
                    <tr className="border-t border-border font-bold">
                      <td className="pt-2.5 pb-1.5">{t("total")}</td>
                      <td className="pt-2.5 pb-1.5 text-end tabular-nums" data-testid="guest-total">
                        {exactMoney(p.folio.totalMinor, cur, locale)}
                      </td>
                    </tr>
                  ) : null}
                  {paid > 0 ? (
                    <tr className="text-success">
                      <td className="py-1.5">{t("paid")}</td>
                      <td className="py-1.5 text-end tabular-nums">
                        {exactMoney(paid, cur, locale)}
                      </td>
                    </tr>
                  ) : null}
                  {p.folio.balanceMinor > 0 ? (
                    <tr>
                      <td className="py-1.5">{t("balance")}</td>
                      <td className="py-1.5 text-end tabular-nums" data-testid="guest-balance">
                        {exactMoney(p.folio.balanceMinor, cur, locale)}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              {p.folio.balanceMinor < 0 && !through ? (
                <p className="text-[13px] text-info-soft-foreground" data-testid="guest-credit">
                  {t("credit", { amount: exactMoney(-p.folio.balanceMinor, cur, locale), host })}
                </p>
              ) : p.folio.balanceMinor <= 0 && paid > 0 ? (
                <p className="text-[13px] text-success-soft-foreground" data-testid="guest-settled">
                  {t("allPaid")}
                </p>
              ) : null}
              {p.toPay.length > 0 ? (
                <div className="mt-2 border-t border-border pt-3" data-testid="guest-to-pay">
                  <h3 className="text-sm font-semibold">{t("toPay")}</h3>
                  {p.cardKept && p.toPay.some((x) => x.dueOn > today) ? (
                    <p className="mt-0.5 text-[13px] text-muted">{t("cardKept")}</p>
                  ) : null}
                  <ul className="mt-1.5 flex flex-col gap-2 text-sm">
                    {p.toPay.map((x) => (
                      <li key={x.id} className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <strong className="tabular-nums">
                            {exactMoney(x.amountMinor, cur, locale)}
                          </strong>{" "}
                          <span className="text-muted">
                            {x.dueOn <= today
                              ? t("dueNow")
                              : t("dueOn", { date: day(x.dueOn, locale) })}
                          </span>
                          {x.note ? (
                            <span className="block text-[13px] text-muted">
                              <bdi>{x.note}</bdi>
                            </span>
                          ) : null}
                        </span>
                        {online ? (
                          <form action={payNowAction}>
                            <input type="hidden" name="id" value={x.id} />
                            <SubmitButton
                              variant={x.dueOn <= today ? "primary" : "secondary"}
                              size="sm"
                              testId="pay-now"
                              aria-label={t("payNowNamed", {
                                amount: exactMoney(x.amountMinor, cur, locale),
                              })}
                            >
                              {t("payNow")}
                            </SubmitButton>
                          </form>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {p.howToPay ? (
                    <div className="mt-3">
                      <HowToPay words={p.howToPay} />
                    </div>
                  ) : null}
                </div>
              ) : null}
              {p.deposit ? (
                <div
                  className="mt-2 border-t border-border pt-3 text-[13px] leading-relaxed"
                  data-testid="guest-deposit"
                  data-state={p.deposit.state}
                >
                  <h3 className="text-sm font-semibold">{td("title")}</h3>
                  <p className="mt-0.5 text-muted">{depositSentence(p.deposit, td, locale)}</p>
                  {p.deposit.state === "early" ||
                  (p.deposit.state === "open" && p.deposit.byCard) ? (
                    <p className="mt-1">
                      {oneStop(
                        td(p.deposit.byCard ? "byCard" : "early", {
                          date: day(p.deposit.opensOn, locale),
                        }),
                      )}
                    </p>
                  ) : null}
                  {p.deposit.state === "open" && !p.deposit.byCard && online ? (
                    <form action={leaveDepositAction} className="mt-2">
                      <input type="hidden" name="id" value={p.deposit.id} />
                      <SubmitButton size="sm" testId="leave-deposit">
                        {td("leave")}
                      </SubmitButton>
                    </form>
                  ) : null}
                  {p.deposit.state === "open" && p.howToPay && p.toPay.length === 0 ? (
                    <div className="mt-3">
                      <HowToPay words={p.howToPay} />
                    </div>
                  ) : null}
                </div>
              ) : null}
              {p.extras.length > 0 && !cancelled ? (
                <div className="mt-2 border-t border-border pt-3">
                  <h3 className="text-sm font-semibold">{t("extras")}</h3>
                  <ul className="mt-1.5 flex flex-col gap-1.5 text-sm">
                    {p.extras.map((e) => (
                      <li key={e.id} className="flex items-center justify-between gap-3">
                        <span>
                          <bdi>{e.name}</bdi> ·{" "}
                          {e.amountMinor === e.priceMinor
                            ? money(e.priceMinor, cur, locale)
                            : t("extraForStay", {
                                total: money(e.amountMinor, cur, locale),
                                price: t("extraPrice", {
                                  price: money(e.priceMinor, cur, locale),
                                  per: e.per,
                                }),
                              })}
                        </span>
                        <form action={addExtraAction}>
                          <input type="hidden" name="extraId" value={e.id} />
                          <input type="hidden" name="key" value={c.crypto.randomToken(8)} />
                          <SubmitButton
                            variant="secondary"
                            size="sm"
                            testId="add-extra"
                            aria-label={t("addExtraNamed", { extra: e.name })}
                          >
                            {t("addExtra")}
                          </SubmitButton>
                        </form>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {!cancelled ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {p.cancellation.allowed ? (
                    <details className="group w-full" id="cancel" open={sp.cancel === "changed"}>
                      <summary
                        className={cn(
                          pill,
                          "h-8 cursor-pointer list-none border-border px-3 text-[13px] text-foreground hover:bg-default",
                        )}
                      >
                        {p.cancellation.feeNowMinor > 0
                          ? t("cancelWithFee", {
                              fee: money(p.cancellation.feeNowMinor, cur, locale),
                            })
                          : t("cancelFreeShort")}
                      </summary>
                      <form
                        action={cancelBookingAction}
                        className="mt-2 flex flex-col gap-2 rounded-xl bg-default p-3 text-sm"
                      >
                        {/* what they agree to is what they read: the fee can change at midnight */}
                        <input type="hidden" name="fee" value={p.cancellation.feeNowMinor} />
                        <input type="hidden" name="back" value={p.cancellation.backMinor} />
                        {sp.cancel === "changed" ? (
                          <Alert tone="warning" live>
                            {t("cancelChanged")}
                          </Alert>
                        ) : null}
                        <p>
                          {p.cancellation.feeNowMinor > 0
                            ? t("cancelFee", {
                                fee: money(p.cancellation.feeNowMinor, cur, locale),
                              })
                            : lastFree
                              ? t("cancelFreeUntil", { date: day(lastFree, locale) })
                              : t("cancelFree")}
                          {p.cancellation.backMinor > 0
                            ? ` ${t("cancelBack", { amount: money(p.cancellation.backMinor, cur, locale) })}`
                            : ""}
                        </p>
                        <SubmitButton
                          variant="danger"
                          size="sm"
                          className="self-start"
                          testId="cancel-booking"
                          pendingLabel={t("cancelling")}
                        >
                          {t("cancelConfirm")}
                        </SubmitButton>
                      </form>
                    </details>
                  ) : (
                    <p className="text-[13px] text-muted" data-testid="cancel-elsewhere">
                      {p.cancellation.channel
                        ? t("cancelThere", { channel: channelLabel(p.cancellation.channel) })
                        : t("cancelNotAllowed")}
                    </p>
                  )}
                </div>
              ) : null}
            </Tile>
            <Tile title={t("messagesTitle")} className="p-5" id="messages">
              <ul className="flex flex-col gap-2 text-sm" data-testid="guest-messages">
                {p.messages.length === 0 ? (
                  <li className="text-[13px] text-muted">{t("noMessages", { host })}</li>
                ) : null}
                {p.messages.map((m, i) => (
                  <li
                    key={i}
                    data-direction={m.direction}
                    className={cn(
                      "max-w-[85%] rounded-2xl px-3 py-2",
                      m.direction === "inbound"
                        ? "self-end bg-accent-soft text-accent-soft-foreground"
                        : "self-start bg-default",
                    )}
                  >
                    {m.body.trim() ? (
                      <p className="whitespace-pre-wrap">
                        <bdi>
                          <LinkedText>{m.body}</LinkedText>
                        </bdi>
                      </p>
                    ) : null}
                    {m.files.map((f, n) => (
                      <p key={n} className="italic">
                        {sent(f)}
                      </p>
                    ))}
                    <span className="mt-0.5 block text-[11px] text-muted">
                      {m.direction === "inbound" ? t("you") : host} · {there(m.sentAt)}
                    </span>
                  </li>
                ))}
              </ul>
              <form action={sendGuestMessageAction} className="mt-2 flex gap-2">
                <Input
                  name="body"
                  placeholder={t("messagePlaceholder")}
                  required
                  aria-label={t("messages")}
                  className="rounded-full"
                />
                <SubmitButton testId="send-guest-message" pendingLabel={t("sending")}>
                  {t("send")}
                </SubmitButton>
              </form>
            </Tile>
          </div>
        </div>
      </SiteMain>
      <SiteFooter
        left={<span>© {org.name}</span>}
        right={
          <span>
            {t("poweredBy")} <strong className="font-semibold text-accent">OTAbridge</strong>
          </span>
        }
      />
    </>
  );
}
