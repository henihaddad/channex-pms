import type React from "react";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLine, icsFor, ourCharge, type OurCharge } from "@pms/core";
import { asSystem } from "@pms/db";
import { guestPortal, type GuestMoneyView } from "@pms/jobs";
import { engineDeps, orgBrand } from "@/server/booking-engine";
import { currentGuest } from "@/server/guest-session";
import {
  asWritten,
  clock,
  colon,
  day,
  dayInText,
  daysFrom,
  dotted,
  exactMoney,
  money,
} from "@/lib/format";
import { LinkedText } from "@/components/linked-text";
import { Brand, SiteFooter, SiteHeader, SiteMain } from "@/components/site";
import { cn, ConfirmSubmit, Input, LinkButton, SubmitButton, Textarea } from "@/components/ui";
import { PayLines } from "./money";
import {
  addExtraAction,
  cancelBookingAction,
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
function localWhen(iso: string, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}

/** The lines of a bill we write ourselves, in the guest's language; the rest is in the host's words. */
const BILL_WORDS = {
  tax: "tax",
  tourist_tax: "touristTax",
  cancellation_fee: "cancellationFee",
  no_show_fee: "noShowFee",
} as const satisfies Record<OurCharge, string>;

const pill =
  "inline-flex h-10 items-center justify-center rounded-full border px-4 text-sm font-semibold transition-colors";

export async function generateMetadata() {
  const t = await getTranslations("guest");
  return { title: t("title") };
}

/**
 * What the guest has to pay or leave right now, with one button, and otherwise what comes next. Not
 * there when there is nothing to say (spec 10 §10.4d).
 */
async function PaymentTile({ money: m }: { money: GuestMoneyView }) {
  const [t, locale] = await Promise.all([getTranslations("guest.pay"), getLocale()]);
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  // asked for by a person before its day: then it is what they came for
  const asked = m.askedEarly && m.balance.kind === "due" ? m.balance.dueMinor : 0;
  const now = m.owed.nowMinor || asked;
  const line = m.owed.lines.find((l) => l.openMinor > 0);
  const d = m.deposit?.state === "asked" && !m.stay.off ? m.deposit : null;
  const leave = d?.open && d.willBe !== null;
  if (m.balance.kind !== "due" && !d) return null;
  const urgent = now > 0 || leave;
  return (
    <Tile
      title={t("title")}
      className={urgent ? "border-warning/40 bg-warning-soft/60" : undefined}
      data-testid="payment-tile"
      data-due={now}
    >
      <div className="flex flex-col gap-1.5 text-[13px] text-muted">
        {m.card?.refused ? (
          <p className="text-foreground">
            {t("refused", { card: m.card.label, date: dayInText(m.card.refused.on, locale) })}
          </p>
        ) : null}
        {now > 0 ? (
          <p className="text-foreground">
            {asked > 0
              ? t("tileAsked", { amount: cash(now) })
              : line?.state === "late"
                ? t("tileLate", { amount: cash(now), date: dayInText(line.dueOn, locale) })
                : t("tileDue", { amount: cash(now) })}
          </p>
        ) : line ? (
          <p>
            {t(m.card ? "nextFromCard" : "nextOn", {
              amount: cash(line.openMinor),
              date: dayInText(line.dueOn, locale),
              card: m.card?.label ?? "",
            })}
          </p>
        ) : m.owed.onArrivalMinor > 0 ? (
          <p>{t("restOnArrival", { amount: cash(m.owed.onArrivalMinor) })}</p>
        ) : null}
        {d ? (
          <p>
            {leave
              ? t("tileDeposit", { amount: cash(d.amountMinor) })
              : d.willBe === null
                ? t("deposit.askHand", { amount: cash(d.amountMinor) })
                : `${t("deposit.title")}${colon(locale)}${cash(d.amountMinor)}. ${t("deposit.early", { date: dayInText(d.opensOn, locale) })}`}
          </p>
        ) : null}
      </div>
      <LinkButton
        href="/guest/pay"
        size="sm"
        variant={urgent ? "primary" : "secondary"}
        className="mt-1 self-start"
        data-testid="open-payment"
      >
        {!m.online || !urgent
          ? t("tileOpen")
          : now > 0
            ? t("pay", { amount: cash(now) })
            : t("deposit.leave", { amount: cash(d!.amountMinor) })}
      </LinkButton>
    </Tile>
  );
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
  searchParams: Promise<{ token?: string; to?: string; error?: string }>;
}) {
  const sp = await searchParams;
  if (sp.token)
    redirect(
      `/api/v1/guest/enter?token=${encodeURIComponent(sp.token)}${sp.to === "pay" ? "&to=pay" : ""}`,
    );
  const [t, tg, locale] = await Promise.all([
    getTranslations("guest"),
    getTranslations("guides"),
    getLocale(),
  ]);
  const guest = await currentGuest();
  if (!guest)
    return (
      <>
        <SiteHeader brand={<Brand name="OTAbridge" />} />
        <SiteMain id="main" className="max-w-[640px] py-12">
          <Tile title={<span className="font-display text-2xl">{t("title")}</span>}>
            <p className="text-sm text-muted" data-testid="guest-link-required">
              {sp.error ? t("linkInvalid") : t("linkRequired")}
            </p>
          </Tile>
        </SiteMain>
      </>
    );
  const c = await engineDeps();
  const [p, org] = await Promise.all([
    asSystem(c.db, guest.orgId, (tx) => guestPortal(c, tx, guest.orgId, guest.bookingId)),
    orgBrand(guest.orgId),
  ]);
  if (!p) redirect("/guest?error=invalid");
  const cur = p.currency;
  const today = c.clock.today(p.property.timezone).toString();
  const until = daysFrom(today, p.arrivalDate);
  const first = p.guestName.split(" ")[0] || p.guestName;
  const host = org.name;
  // cancelled, or given up on: nothing is left to arrive for, and nothing says how to get in (GUIDE-3)
  const off = p.off !== null;
  const cancelled = p.off === "cancelled";
  const greeting = off
    ? t(cancelled ? "greetCancelled" : "greetMissed", { name: first })
    : until > 1
      ? t("greetDays", { name: first, days: until })
      : until === 1
        ? t("greetTomorrow", { name: first })
        : until === 0
          ? t("greetToday", { name: first })
          : today < p.departureDate
            ? t("greetStaying", { name: first, date: dayInText(p.departureDate, locale) })
            : t("greetAfter", { name: first });
  const address = addressLine(p.property.address) ?? "";
  const ics = icsFor({
    uid: p.bookingId,
    propertyTitle: p.property.title,
    address,
    arrivalDate: p.arrivalDate,
    departureDate: p.departureDate,
    checkInTime: clock(p.property.checkInTime),
    checkOutTime: clock(p.property.checkOutTime),
    reference: p.reference,
    portalUrl: `${c.appUrl ?? ""}/guest`,
  });
  const lineWords = (l: (typeof p.charges)[number]) => {
    const ours = ourCharge(l);
    const what = ours ? t(BILL_WORDS[ours]) : l.description;
    return l.times > 1 ? `${what} × ${l.times}` : what;
  };
  const { balance, unusedMinor } = p.money;
  // what was agreed counts for a stay that takes place, and only where it is paid here
  const booked =
    off || balance.kind === "ota"
      ? []
      : [
          { name: t("stayNights", { count: p.nights }), amountMinor: p.price.nightsMinor },
          ...p.price.services,
          ...(unusedMinor > 0 ? [{ name: t("notUsed"), amountMinor: -unusedMinor }] : []),
        ];
  const taken = new Set(p.charges.filter((c) => c.kind === "extra").map((c) => c.description));
  const leaving = {
    date: dayInText(p.departureDate, locale),
    time: clock(p.property.checkOutTime),
  };
  const cancelFee = money(p.cancellation.feeNowMinor, cur, locale);
  const city = p.property.address.city;
  return (
    <>
      <SiteHeader brand={<Brand name={org.name} />}>
        <span className="text-[13px] text-muted">
          {t("yourStay")} · <strong className="font-semibold text-foreground">{p.reference}</strong>
        </span>
      </SiteHeader>
      <SiteMain id="main" className="flex max-w-[1088px] flex-col gap-4 pt-6 pb-12 sm:pt-8">
        <div
          className="flex flex-col gap-4"
          data-testid="guest-stay"
          data-status={p.off ?? p.status}
        >
          {/* the stay, the countdown and the door code */}
          <section className="relative flex flex-wrap items-start justify-between gap-6 overflow-hidden rounded-[20px] bg-foreground p-5 text-white sm:p-8">
            <div className="bridge-rail absolute inset-x-0 top-0 h-[3px]" aria-hidden="true" />
            <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-2">
              <p className="text-xs font-semibold tracking-[0.08em] text-accent-soft uppercase">
                {dotted(locale, p.property.title, city)}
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
                {address && !cancelled ? (
                  <a
                    href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`}
                    rel="noopener noreferrer"
                    target="_blank"
                    className={cn(pill, "border-white/25 text-white hover:bg-white/10")}
                  >
                    {t("directions")}
                  </a>
                ) : null}
                {off ? null : (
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
            {off ? null : (
              <div
                className="flex w-full flex-col gap-2 rounded-2xl bg-white/[0.06] p-[18px] sm:w-[300px]"
                data-testid="guest-access"
                data-state={p.access.state}
              >
                <span className="text-[13px] text-rail-foreground">{t("accessCode")}</span>
                {p.access.state === "revealed" ? (
                  <>
                    <code
                      className="font-display text-[28px] font-bold tracking-[0.2em] text-accent-soft"
                      data-testid="door-code"
                    >
                      {p.access.code}
                    </code>
                    <span className="text-xs text-rail-foreground">
                      {t("accessValid", {
                        from: day(p.access.validFrom, locale),
                        to: day(p.access.validTo, locale),
                      })}
                    </span>
                  </>
                ) : (
                  <>
                    <span
                      className="font-display text-[26px] tracking-[0.35em] text-accent-soft"
                      aria-hidden="true"
                    >
                      ••••#
                    </span>
                    <span className="text-xs leading-relaxed text-rail-foreground">
                      {p.access.state === "hidden"
                        ? t("accessHidden", {
                            when: localWhen(p.access.opensAt, p.property.timezone, locale),
                          })
                        : t("accessNone")}
                    </span>
                  </>
                )}
              </div>
            )}
          </section>

          {cancelled ? (
            <Tile className="border-danger/30 bg-danger-soft">
              <p data-testid="guest-cancelled" className="text-sm text-danger-soft-foreground">
                {t("cancelled")}
              </p>
            </Tile>
          ) : off ? (
            <Tile className="border-warning/40 bg-warning-soft">
              <p data-testid="guest-missed" className="text-sm text-warning-soft-foreground">
                {t(today < p.departureDate ? "missed" : "missedOver")}
              </p>
            </Tile>
          ) : null}

          {/* before you arrive, then the guide the manager wrote */}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <PaymentTile money={p.money} />
            {!off ? (
              <Tile
                title={t("beforeArrive")}
                className={
                  p.preCheckin.completedAt ? undefined : "border-warning/40 bg-warning-soft/60"
                }
              >
                {p.preCheckin.completedAt ? (
                  <p
                    className="text-[13px] text-success-soft-foreground"
                    data-testid="precheckin-done"
                  >
                    {t("preCheckinDone", { time: day(p.preCheckin.completedAt, locale) })}
                  </p>
                ) : (
                  <p className="text-[13px] text-muted">{t("preCheckinHint")}</p>
                )}
                <form action={savePreCheckinAction} className="mt-1 flex flex-col gap-2">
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
                  {p.preCheckin.askedBefore.length > 0 ? (
                    <p className="text-[13px] wrap-anywhere text-muted" data-testid="asked-before">
                      {t("askedWhenBooking", {
                        list: asWritten(locale, ...p.preCheckin.askedBefore),
                      })}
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
                    <span className="text-muted">{tg(`fields.${section.kind}_${field}`)}:</span>{" "}
                    <code className="rounded bg-background px-1.5 py-0.5">{value}</code>
                  </p>
                ))}
                {section.kind === "departure" ? (
                  <p className="text-[13px]">{t("checkOutWhen", leaving)}</p>
                ) : null}
                {section.body ? (
                  <p className="as-written text-[13px] leading-relaxed whitespace-pre-wrap text-muted">
                    <LinkedText>{section.body}</LinkedText>
                  </p>
                ) : null}
              </Tile>
            ))}
            {p.property.houseManual ? (
              <Tile title={t("houseManual")}>
                <p className="as-written text-[13px] leading-relaxed whitespace-pre-wrap text-muted">
                  <LinkedText>{p.property.houseManual}</LinkedText>
                </p>
              </Tile>
            ) : null}
            {off || p.guide.some((s) => s.kind === "departure") ? null : (
              <Tile title={t("checkOutTitle")}>
                <p className="text-[13px] leading-relaxed text-muted">
                  {t("checkOutLine", leaving)}
                </p>
              </Tile>
            )}
          </div>

          {/* the bill and the conversation */}
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Tile title={t("yourBooking")} className="p-5">
              <table className="w-full text-sm" data-testid="guest-folio">
                <tbody>
                  {booked.map((l, i) => (
                    <tr key={i}>
                      <td className="py-1.5">{l.name}</td>
                      <td className="py-1.5 text-end tabular-nums">
                        {exactMoney(l.amountMinor, cur, locale)}
                      </td>
                    </tr>
                  ))}
                  {p.charges.map((l, i) => (
                    <tr key={i} data-kind={l.kind}>
                      <td className="py-1.5">{lineWords(l)}</td>
                      <td className="py-1.5 text-end tabular-nums">
                        {exactMoney(l.amountMinor, cur, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {balance.kind === "ota" ? (
                <p className="text-[13px] text-muted">{t("pay.elsewhere")}</p>
              ) : (
                <div className="border-t border-border pt-2.5">
                  <PayLines money={p.money} />
                </div>
              )}
              {p.extras.length > 0 && !off ? (
                <div className="mt-2 border-t border-border pt-3">
                  <h3 className="text-sm font-semibold">{t("extras")}</h3>
                  <ul className="mt-1.5 flex flex-col gap-1.5 text-sm">
                    {p.extras.map((e) => (
                      <li key={e.id} className="flex items-center justify-between gap-3">
                        <span>
                          {e.name} ·{" "}
                          {t("extraPrice", { price: money(e.priceMinor, cur, locale), per: e.per })}
                          {e.totalMinor === e.priceMinor ? null : (
                            <span className="block text-[13px] text-muted">
                              {t("extraTotal", { total: money(e.totalMinor, cur, locale) })}
                            </span>
                          )}
                        </span>
                        <form action={addExtraAction}>
                          <input type="hidden" name="extraId" value={e.id} />
                          <SubmitButton
                            variant="secondary"
                            size="sm"
                            testId="add-extra"
                            aria-label={t(taken.has(e.name) ? "addAnotherNamed" : "addExtraNamed", {
                              extra: e.name,
                            })}
                          >
                            {t(taken.has(e.name) ? "addAnother" : "addExtra")}
                          </SubmitButton>
                        </form>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {!off ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {p.cancellation.allowed ? (
                    <form action={cancelBookingAction}>
                      <ConfirmSubmit
                        variant="secondary"
                        confirmVariant="danger"
                        title={t("cancelTitle")}
                        body={[
                          p.cancellation.feeNowMinor > 0
                            ? t("cancelFee", { fee: cancelFee })
                            : t("cancelFree"),
                          p.cancellation.backMinor > 0
                            ? t("cancelBack", {
                                amount: money(p.cancellation.backMinor, cur, locale),
                              })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        confirmLabel={t("cancelConfirm")}
                        cancelLabel={t("cancelKeep")}
                        pendingLabel={t("cancelling")}
                        testId="cancel-booking"
                      >
                        {p.cancellation.feeNowMinor > 0
                          ? t("cancelWithFee", { fee: cancelFee })
                          : t("cancelFreeShort")}
                      </ConfirmSubmit>
                    </form>
                  ) : (
                    <p className="text-[13px] text-muted" data-testid="cancel-elsewhere">
                      {p.cancellation.channel
                        ? t("cancelThere", { channel: p.cancellation.channel })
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
                    <p className="as-written wrap-break-word whitespace-pre-wrap">
                      <LinkedText>{m.body}</LinkedText>
                    </p>
                    <span className="mt-0.5 block text-[11px] text-muted">
                      {m.direction === "inbound" ? t("you") : host} · {day(m.sentAt, locale)}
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
