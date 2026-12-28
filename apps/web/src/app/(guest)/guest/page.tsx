import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLine, icsFor } from "@pms/core";
import { asSystem } from "@pms/db";
import { guestPortal, noLinkFor, paymentsAhead } from "@pms/jobs";
import { container } from "@/server/container";
import { orgBrand } from "@/server/booking-engine";
import { currentGuest } from "@/server/guest-session";
import { clock, dateThere, day, dayInWords, daysFrom, money } from "@/lib/format";
import { CopyButton } from "@/components/copy-button";
import { MessageText } from "@/components/message-text";
import { Brand, SiteFooter, SiteHeader, SiteMain } from "@/components/site";
import type { SayExtras } from "@/components/stay-extras-text";
import { cn, Input, SubmitButton } from "@/components/ui";
import Link from "@/components/link";
import { Bill, cancelWords } from "./bill";
import { CheckInCard } from "./check-in-card";
import { cancelBookingAction, sendGuestMessageAction } from "./guest.actions";
import { PayNow } from "./pay-now";
import { offersShown, StayOffers } from "./stay-offers";
import { Tile } from "./tile";
import { localWhen } from "./when";

const pill =
  "inline-flex h-10 items-center justify-center rounded-full border px-4 text-sm font-semibold transition-colors";

export async function generateMetadata() {
  const t = await getTranslations("guest");
  return { title: t("title") };
}

/**
 * The guest portal (spec 10 §10.6; persona: the guest before and during the stay): a
 * greeting that counts down to arrival, the door code at its window, the guide written
 * for the place, how far the online check-in is, the bill with extras and cancellation, and
 * the thread with the host. The same page reads as a single column on a phone.
 */
export default async function GuestPortalPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string; extras?: string }>;
}) {
  const sp = await searchParams;
  if (sp.token) redirect(`/api/v1/guest/enter?token=${encodeURIComponent(sp.token)}`);
  const [t, tg, te, tc, locale] = await Promise.all([
    getTranslations("guest"),
    getTranslations("guides"),
    getTranslations("stayExtras"),
    getTranslations("charges"),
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
  const c = await container();
  const [p, org, ahead] = await Promise.all([
    asSystem(c.db.db, guest.orgId, (tx) => guestPortal(c, tx, guest.orgId, guest.bookingId)),
    orgBrand(guest.orgId),
    asSystem(c.db.db, guest.orgId, (tx) => paymentsAhead(c, tx, guest.orgId, guest.bookingId)),
  ]);
  if (!p) redirect("/guest?error=invalid");
  const cur = p.currency;
  const today = c.clock.today(p.property.timezone).toString();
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
            ? t("greetStaying", { name: first, date: dayInWords(p.departureDate, locale, true) })
            : t("greetAfter", { name: first });
  const address = addressLine(p.property.address);
  const payable = p.folio.balanceMinor > 0 && noLinkFor(c, p.cancellation.onChannel) === null;
  const ics = icsFor({
    uid: p.bookingId,
    propertyTitle: p.property.title,
    address,
    arrivalDate: p.arrivalDate,
    departureDate: p.departureDate,
    checkInTime: clock(p.property.checkInTime),
    checkOutTime: clock(p.property.checkOutTime),
    reference: p.reference,
    portalUrl: `${c.config.NEXT_PUBLIC_APP_URL}/guest`,
  });
  const city = p.property.address.city;
  const gone = sp.extras === "gone";
  const offered =
    !cancelled &&
    (gone || p.extras.length > 0 || offersShown(p, te as unknown as SayExtras, locale).length > 0);
  // what the guest has to do comes first, on a phone too
  const { view, row } = p.checkIn;
  const toDo =
    !cancelled &&
    view.progress.steps.length > 0 &&
    // once it is done there is nothing to look at here while they stay
    (view.progress.done ? today <= p.arrivalDate : today < p.departureDate);
  const opens = (iso: string): string => localWhen(iso, p.property.timezone, locale);
  const leaving = (
    <p className="text-[13px] leading-relaxed text-muted">
      {t("checkOutLine", {
        date: day(p.departureDate, locale),
        time: clock(p.property.checkOutTime),
      })}
    </p>
  );
  const beforeArrival = toDo ? (
    <CheckInCard
      view={view}
      completedOn={row.completedAt && dateThere(row.completedAt, p.property.timezone)}
      held={p.access.state === "held"}
    />
  ) : null;
  return (
    <>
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
              <h1 className="font-display text-[26px] leading-tight font-extrabold tracking-[-0.025em] text-balance sm:text-[34px]">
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
                {payable ? (
                  <a
                    href="#bill"
                    className={cn(pill, "border-accent-soft text-accent-soft hover:bg-white/10")}
                    data-testid="to-bill"
                  >
                    {t("stillToPay")} · {money(p.folio.balanceMinor, cur, locale)}
                  </a>
                ) : null}
                {address ? (
                  <a
                    href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`}
                    rel="noopener noreferrer"
                    target="_blank"
                    className={cn(pill, "border-white/25 text-white hover:bg-white/10")}
                  >
                    {t("directions")}
                  </a>
                ) : null}
                <a
                  href={`data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`}
                  download={`${p.reference}.ics`}
                  className={cn(pill, "border-white/25 text-white hover:bg-white/10 max-sm:hidden")}
                >
                  {t("addToCalendar")}
                </a>
              </div>
            </div>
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
                    <bdi dir="ltr">{p.access.code}</bdi>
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
                    <bdi dir="ltr">••••#</bdi>
                  </span>
                  <span className="text-xs leading-relaxed text-rail-foreground">
                    {p.access.state === "hidden"
                      ? t("accessHidden", { when: opens(p.access.opensAt) })
                      : p.access.state === "held"
                        ? c.clock.now().toString() < p.access.opensAt
                          ? t("accessHeldFrom", { when: opens(p.access.opensAt) })
                          : t("accessHeld")
                        : t("accessNone")}
                  </span>
                  {p.access.state === "held" ? (
                    <Link
                      href="/guest/check-in"
                      className={cn(pill, "mt-1 self-start border-white bg-white text-foreground")}
                    >
                      {t("checkInNow")}
                    </Link>
                  ) : null}
                </>
              )}
            </div>
          </section>

          {cancelled ? (
            <Tile className="border-danger/30 bg-danger-soft">
              <p data-testid="guest-cancelled" className="text-sm text-danger-soft-foreground">
                {t("cancelled")}
              </p>
            </Tile>
          ) : null}

          {offered ? (
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-3">
              {beforeArrival}
              <StayOffers p={p} host={host} gone={gone} />
            </div>
          ) : null}

          {/* before you arrive, then the guide the manager wrote */}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {offered ? null : beforeArrival}
            {p.guide.map((section) => (
              <Tile
                key={section.kind}
                title={section.heading ?? tg(`sections.${section.kind}`)}
                data-testid="guest-guide"
              >
                {section.kind === "departure" ? leaving : null}
                {Object.entries(section.fields).map(([field, value]) => (
                  <p
                    key={field}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]"
                  >
                    <span className="text-muted">{tg(`fields.${section.kind}_${field}`)}:</span>
                    {field === "phone" ? (
                      <a
                        href={`tel:${value.replace(/[^\d+]/g, "")}`}
                        dir="ltr"
                        className="font-semibold text-accent underline underline-offset-2"
                        data-testid="call"
                      >
                        {value}
                      </a>
                    ) : (
                      <code dir="ltr" className="rounded bg-background px-1.5 py-0.5">
                        {value}
                      </code>
                    )}
                    {field === "password" ? (
                      <CopyButton value={value} label={t("copy")} copied={t("copied")} />
                    ) : null}
                  </p>
                ))}
                {section.body ? (
                  <p
                    className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]"
                    dir="auto"
                  >
                    {section.body}
                  </p>
                ) : null}
              </Tile>
            ))}
            {p.property.houseManual ? (
              <Tile title={t("houseManual")}>
                <p
                  className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]"
                  dir="auto"
                >
                  {p.property.houseManual}
                </p>
              </Tile>
            ) : null}
            {p.guide.some((s) => s.kind === "departure") ? null : (
              <Tile title={t("checkOutTitle")}>{leaving}</Tile>
            )}
          </div>

          {/* the bill and the conversation */}
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Tile title={t("yourBooking")} className="scroll-mt-4 p-5" id="bill">
              <Bill p={p} locale={locale} t={t} tc={tc} />
              {payable ? (
                <PayNow
                  openMinor={p.folio.balanceMinor}
                  ahead={ahead}
                  currency={cur}
                  locale={locale}
                  t={t}
                />
              ) : null}
              {!cancelled ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {p.cancellation.allowed ? (
                    <details className="group w-full">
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
                        <p data-testid="cancel-terms">{cancelWords(p, locale, t).join(" ")}</p>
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
                      {p.cancellation.onChannel
                        ? t("cancelOnChannel", { channel: p.cancellation.onChannel })
                        : t("cancelNotAllowed")}
                    </p>
                  )}
                </div>
              ) : null}
            </Tile>
            <Tile title={t("messagesTitle")} className="p-5" id="messages">
              {/* reversed, so that it opens at its end: the newest message is what people look for */}
              <div
                className="scrollbar -mx-2 flex max-h-[min(460px,60vh)] flex-col-reverse overflow-y-auto overscroll-contain px-2"
                role="log"
                aria-label={t("messagesTitle")}
                tabIndex={0}
              >
                <ul className="flex shrink-0 flex-col gap-2 text-sm" data-testid="guest-messages">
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
                      <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {m.direction === "inbound" ? m.body : <MessageText text={m.body} />}
                      </p>
                      <span className="mt-0.5 block text-[11px] text-muted">
                        {m.direction === "inbound" ? t("you") : host} ·{" "}
                        {day(dateThere(m.sentAt, p.property.timezone), locale)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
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
