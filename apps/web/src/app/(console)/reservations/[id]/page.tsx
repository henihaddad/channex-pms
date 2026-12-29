import { cache, type ReactNode } from "react";
import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import {
  checkinFormState,
  comesEarly,
  localTime,
  revisionEvent,
  stayStatus,
  type RevisionEvent,
} from "@pms/core";
import {
  Button,
  Card,
  Chip,
  ConfirmSubmit,
  Description,
  Input,
  LinkButton,
  PageHeader,
  SubmitButton,
  cn,
  buttonClasses,
} from "@/components/ui";
import {
  asWritten,
  comesAt,
  commas,
  countryName,
  day,
  dayMonth,
  exactMoney,
  instantOf,
  languageName,
  nightsBetween,
  stay,
} from "@/lib/format";
import { channelLook } from "@/lib/channel";
import { partWords, type SayPlan } from "@/lib/payment-words";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import { StayDoors } from "@/components/doors/stay-doors";
import { StayHours } from "@/components/stay-hours";
import { placeName } from "@/lib/place";
import { guard } from "@/server/guard";
import { sendReplyAction } from "../../inbox/inbox.actions";
import {
  acknowledgeAction,
  autoAssignAction,
  cancelDirectBookingAction,
  loadBookingConversation,
  loadReservation,
  noShowAction,
  stayStateAction,
  undoNoShowAction,
  type BookingConversation,
} from "../reservations.actions";
import { BalanceChip, StatusChip, partyWords } from "../words";
import { ExpectedArrival } from "./arrival";
import { Bill } from "./bill";
import { CancelWords, NoShowWords } from "./consequences";
import { Bills } from "./folio";
import { ClashNote, MovedNoteCard } from "./move/notes";
import { Deposit } from "./deposit";
import { Notes } from "./notes";
import { Payments } from "./payments";
import { cancellingWords } from "./terms";
import { ToldCard, ToldNoShow } from "./told";
import { Wishes } from "./wishes";
import {
  ChangeDates,
  GuestContact,
  InstrumentPanel,
  Kbd,
  OpenPortalButton,
  ReservationHotkeys,
  SendConfirmation,
  StayRoom,
} from "./panels";

/** One load per request: the title and the page read the same reservation (and one audit row). */
const reservation = cache((id: string) => guard(() => loadReservation(id)));

/** "Ana Silva · Reservation". */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [t, v] = await Promise.all([getTranslations("reservations"), reservation(id)]);
  const lead = v.detail.rooms[0]?.guestNames[0];
  const name = lead ? `${lead.name} ${lead.surname}`.trim() : v.detail.otaReservationCode;
  return { title: name ? `${name} · ${t("reservation")}` : t("reservation") };
}

/** "14–17 Nov", "30 Nov–2 Dec". */
function range(a: string, d: string, locale: string): string {
  const [da, ma] = dayMonth(a, locale).split(" ");
  const dd = dayMonth(d, locale);
  return ma && dd.endsWith(ma) ? `${da}–${dd}` : `${dayMonth(a, locale)}–${dd}`;
}

/**
 * One reservation (spec 08 §8.2, design canvas November 2026): what the stay is and its four
 * key facts up top, the money, the conversation and the rooms in the wide column; the guest,
 * the actions, a readable timeline and the turnover in the narrow one. Above both, only when there
 * is something to do: the stay is booked twice, or it moved and the guest may not know. Single
 * keys C, M, D, $ and O press the buttons that carry them.
 */
export default async function ReservationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // the reservation and its conversation are separate reads: fetch them together
  const [t, tm, tplans, price, locale, v, convo] = await Promise.all([
    getTranslations("reservations"),
    getTranslations("reservations.move"),
    getTranslations("paymentPlans"),
    getTranslations("stayPrice"),
    getLocale(),
    reservation(id),
    // no `message:read` (or an impersonating operator): the card is left out, the page still works
    loadBookingConversation(id).catch(() => undefined) as Promise<
      BookingConversation | null | undefined
    >,
  ]);
  const { detail: d, money } = v;
  const plans = tplans as unknown as SayPlan;
  const { moves, moved, clash, may } = v.whereabouts;
  const direct = money.direct;
  const look = channelLook(d.otaName);
  const ch = { ...look, label: look.direct ? t("direct") : look.label };
  const live = d.status !== "cancelled";
  const lead = d.rooms[0]?.guestNames[0];
  const guestName = lead ? `${lead.name} ${lead.surname}`.trim() : (d.otaReservationCode ?? "—");
  const firstName = lead?.name ?? guestName;
  const ref = d.otaReservationCode ?? d.id.slice(0, 8).toUpperCase();
  const isSingle = d.propertyKind === "single_unit";
  const nights = nightsBetween(d.arrivalDate, d.departureDate);
  const adults = d.rooms.reduce((a, r) => a + r.occupancy.adults, 0);
  const children = d.rooms.reduce((a, r) => a + r.occupancy.children, 0);
  const status = stayStatus({
    status: d.status,
    mappingState: d.mappingState,
    unassignedRooms: isSingle ? 0 : d.rooms.filter((r) => !r.assignedUnitId).length,
    unacknowledged: d.unacknowledged,
    stayStates: d.rooms.map((r) => r.stayState),
  });
  const form = d.preCheckin
    ? checkinFormState({
        completedAt: d.preCheckin.completedAt,
        guestsListed: d.preCheckin.guests,
        guestsExpected: adults + children,
      })
    : checkinFormState({ completedAt: null, guestsListed: 0, guestsExpected: adults + children });
  const cur = (m: number) => exactMoney(m, d.currency, locale);
  // on the place's own clock, like the hours of the stay above it
  const when = (iso: string) => {
    const { date, time } =
      iso.length > 10 ? localTime(instantOf(iso), d.timezone) : { date: iso, time: "" };
    const diff = Math.round(
      (Date.parse(`${v.today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000,
    );
    const dword =
      diff === 0 ? t("when.today") : diff === 1 ? t("when.yesterday") : dayMonth(date, locale);
    return time && diff <= 1 ? `${dword} ${time}` : dword;
  };

  // the readable timeline: revisions in words, then what happened here
  const chrono = [...d.revisions].reverse();
  const revEvents = chrono.map((r, i) => {
    const prev = chrono[i - 1];
    return {
      at: r.insertedAt,
      ev: revisionEvent({
        diff: r.diff,
        revisionType: r.revisionType,
        amountMinor: r.amountMinor,
        previousAmountMinor: prev?.amountMinor ?? null,
        guests: r.guests,
        previousGuests: prev?.guests ?? null,
      }),
    };
  });
  const by = direct ? t("tl.byYou") : t("tl.by", { channel: ch.label });
  const revText = (ev: RevisionEvent, at: string): [string, string] => {
    if (ev.kind === "booked") return [t("tl.booked"), `${ch.label} · ${when(at)} · ${ref}`];
    if (ev.kind === "cancelled") return [t("tl.cancelled"), `${by} · ${when(at)}`];
    if (ev.kind === "dates_changed")
      return [
        t("tl.datesChanged", { range: range(ev.to.arrival, ev.to.departure, locale) }),
        `${by} · ${when(at)} · ${t("tl.was", { value: range(ev.from.arrival, ev.from.departure, locale) })}`,
      ];
    if (ev.kind === "guests_changed")
      return [
        t("tl.guestsChanged", { n: ev.to }),
        `${by} · ${when(at)} · ${t("tl.was", { value: ev.from })}`,
      ];
    if (ev.kind === "amount_changed")
      return [
        t("tl.totalChanged", { amount: cur(ev.toMinor) }),
        `${by} · ${when(at)}${ev.fromMinor !== null ? ` · ${t("tl.was", { value: cur(ev.fromMinor) })}` : ""}`,
      ];
    if (ev.kind === "arrival_changed")
      return [
        t("tl.arrivalChanged", comesAt(ev.to)),
        `${by} · ${when(at)}${ev.from ? ` · ${t("tl.was", { value: ev.from })}` : ""}`,
      ];
    if (ev.kind === "wishes_changed") return [t("tl.wishesChanged"), `${by} · ${when(at)}`];
    return [t("tl.updated"), `${by} · ${when(at)}`];
  };
  const timeline = [
    ...revEvents.map(({ at, ev }) => {
      const [title, sub] = revText(ev, at);
      return { at, title, sub, accent: ev.kind !== "booked" };
    }),
    ...d.events.map((e) => ({
      at: e.at,
      title:
        e.kind === "message_sent"
          ? e.detail
            ? t("tl.messageSentNamed", { name: e.detail })
            : t("tl.messageSent")
          : t(`tl.${e.kind}`, {
              channel: ch.label,
              amount: e.kind.startsWith("deposit_") ? cur(Number(e.detail)) : "",
            }),
      sub: [
        // nobody in particular: these can happen by themselves
        ...(/^(code|deposit)_/.test(e.kind)
          ? []
          : [
              e.kind === "message_sent"
                ? t("tl.automation")
                : e.kind === "form_done"
                  ? t("tl.guest")
                  : t("tl.staff"),
            ]),
        when(e.at),
        // the room whose door it is; why a code stopped counting
        ...(e.detail && (e.kind === "code_issued" || e.kind === "code_set") ? [e.detail] : []),
        ...(e.detail && e.kind === "code_revoked" ? [t(`tl.gone.${e.detail}`)] : []),
        // what the channel said to what it was told
        ...(e.kind.startsWith("told_") ? [t(`told.state.${e.detail ?? "sending"}`)] : []),
      ].join(" · "),
      accent: e.kind === "no_show",
    })),
    ...moves.map((m) => ({
      at: m.at,
      title: t("tl.moved", { place: m.to.title }),
      sub: [m.byName ?? t("tl.byYou"), when(m.at), t("tl.was", { value: m.from.title })].join(
        " · ",
      ),
      accent: true,
    })),
  ].sort((a, b) => instantOf(b.at) - instantOf(a.at));

  const latest = revEvents[revEvents.length - 1];
  const datesChange =
    latest && latest.ev.kind === "dates_changed" && chrono.length > 1
      ? { ev: latest.ev, at: latest.at, from: chrono[chrono.length - 2]!.amountMinor }
      : null;
  const firstRoom = d.rooms[0];
  const unitLabel =
    d.rooms
      .map((r) => r.unitName ?? r.roomTypeTitle)
      .filter(Boolean)
      .join(", ") || t("stayStatus.needs_room_short");
  /** A code of their own that a door still knows once this stay is off. */
  const leavesCode = v.wayIn.codes.some((c) => c.madeBy !== "fixed" && c.setAt !== null);
  const expectedRoom = d.rooms.find((r) => r.stayState === "expected");
  const inHouseRoom = d.rooms.find((r) => r.stayState === "checked_in");
  const hidden = (extra: Record<string, string> = {}) => (
    <>
      <input type="hidden" name="bookingId" value={d.id} />
      <input type="hidden" name="propertyId" value={d.propertyId} />
      {Object.entries(extra).map(([k, val]) => (
        <input key={k} type="hidden" name={k} value={val} />
      ))}
    </>
  );
  const nobodyCame = d.rooms.length > 0 && d.rooms.every((r) => r.stayState === "no_show");
  /** Nights are left that could be spent somewhere else. */
  const canGo = live && !nobodyCame && d.departureDate > v.today;
  // somebody who came leaves early or checks out: there is nothing left to cancel
  const arrived = d.rooms.some((r) => ["checked_in", "checked_out"].includes(r.stayState));
  const told = {
    told: v.told,
    channel: ch.label,
    name: firstName,
    timezone: d.timezone,
    locale,
    hidden: hidden(),
    t,
  };
  // the channel hears about the booking, not about a room: only the last one can be told
  const tellsChannel = (roomId: string) =>
    v.told.open.noShow && d.rooms.every((r) => r.id === roomId || r.stayState === "no_show");
  const channelKnows = v.told.reports.some((r) => r.kind === "no_show" && r.state !== "refused");
  /** What they said stays open to change until they are here. */
  const awaited = live && Boolean(expectedRoom) && d.departureDate >= v.today;
  const where = { propertyId: d.propertyId, bookingId: d.id };
  const terms = [
    d.terms.meals.length > 0 &&
      t("terms.meals", { channel: ch.label, text: asWritten(d.terms.meals, locale) }),
    d.terms.promotions.length > 0 &&
      t("terms.promotions", { channel: ch.label, list: commas(d.terms.promotions, locale) }),
    d.terms.paymentInstructions.length > 0 &&
      t("terms.aboutPayment", {
        channel: ch.label,
        text: asWritten(d.terms.paymentInstructions, locale),
      }),
  ].filter((x) => x !== false);
  const cancelsThere = cancellingWords(d.terms.cancelling, v.today, {
    say: (key, values) => t(`terms.${key}`, values),
    cash: cur,
    on: (iso) => dayMonth(iso, locale),
  });
  const tile = (label: string, value: string, sub: string, more?: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1 rounded-card border border-border p-4">
      <span className="text-xs font-semibold text-muted">{label}</span>
      <strong
        title={value}
        className={cn(
          "font-display font-bold tracking-tight",
          // "Wed 30" has to fit beside three others: a day that is cut short says nothing
          value.length > 7 ? "line-clamp-2 text-lg leading-tight" : "truncate text-xl",
        )}
      >
        {value}
      </strong>
      <span className="text-xs text-muted">{sub}</span>
      {more}
    </div>
  );

  return (
    <ClientMessages
      namespaces={[
        "stays",
        "stayPrice",
        "replies.hours",
        "reservations.pay",
        "reservations.refund",
        "alertsPage.text.refund_refused",
        "reservations.deposit",
        "reservations.folio",
        "reservations.actions",
        "reservations.arrival",
        "reservations.wishes",
        "reservations.noteCard",
        "reservations.guestCard",
        "whoseTurn",
        "doors",
        "perPlace",
      ]}
    >
      <div className="flex flex-col gap-5" data-testid="reservation-detail" data-status={d.status}>
        <ReservationHotkeys />
        <PageHeader
          title={guestName}
          tabs={false}
          crumb={[
            { href: "/reservations", label: t("title") },
            { label: guestName, href: `/reservations/${d.id}` },
            { label: ref },
          ]}
        />
        {clash ? (
          <ClashNote
            clash={clash}
            bookingId={d.id}
            guestFallback={t("guest")}
            open={canGo && may.move}
            t={tm}
            locale={locale}
          />
        ) : null}
        {moved && live ? (
          <MovedNoteCard
            moved={moved}
            bookingId={d.id}
            propertyId={d.propertyId}
            here={placeName(d.propertyTitle, firstRoom?.roomTypeTitle)}
            channel={direct ? null : ch.label}
            name={firstName}
            may={{ move: canGo && may.move, tell: may.tell }}
            when={when}
            t={tm}
          />
        ) : null}
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,27rem)]">
          {/* On a phone the two columns are one: the actions and the guest come right after the
              stay, before the long cards. ------------------------ main column */}
          <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
            <Card
              className="max-lg:order-1"
              title={d.propertyTitle}
              description={`${stay(d.arrivalDate, d.departureDate, locale)} · ${t("nights", { n: nights })} · ${partyWords(adults, children, t)}`}
            >
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip status={status} t={t} />
                  <Chip>
                    {ch.label}
                    {d.otaReservationCode ? ` · ${d.otaReservationCode}` : ""}
                  </Chip>
                  {d.revisions.length > 1 && d.revisions[0] ? (
                    <Chip color="info">
                      {direct
                        ? t("chips.updatedByYou", { when: when(d.revisions[0].insertedAt) })
                        : t("chips.updatedBy", {
                            channel: ch.label,
                            when: when(d.revisions[0].insertedAt),
                          })}
                    </Chip>
                  ) : null}
                  {form.kind === "done" ? (
                    <Chip color="success">{t("chips.formDone")}</Chip>
                  ) : form.kind === "missing_guests" ? (
                    <Chip color="warning">{t("chips.formMissing", { n: form.missing })}</Chip>
                  ) : null}
                  {d.unacknowledged && d.lastRevisionId ? (
                    <form action={acknowledgeAction}>
                      {hidden({ revisionId: d.lastRevisionId })}
                      <SubmitButton variant="soft" size="sm" testId="acknowledge">
                        {t("acknowledgeChange")}
                      </SubmitButton>
                    </form>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  {tile(
                    t("tiles.checkIn"),
                    day(d.arrivalDate, locale).split(" ").slice(0, 2).join(" "),
                    t("tiles.from", { time: d.checkInTime }),
                    awaited && (d.arrivalHour || v.mayNote) ? (
                      <ExpectedArrival
                        stay={where}
                        hour={d.arrivalHour}
                        early={d.arrivalHour !== null && comesEarly(d.arrivalHour, d.checkInTime)}
                        can={v.mayNote}
                      />
                    ) : null,
                  )}
                  {tile(
                    t("tiles.checkOut"),
                    day(d.departureDate, locale).split(" ").slice(0, 2).join(" "),
                    t("tiles.by", { time: d.checkOutTime }),
                  )}
                  {tile(
                    t("tiles.room"),
                    unitLabel,
                    firstRoom?.maxOccupancy
                      ? t("tiles.sleeps", { units: d.rooms.length, n: firstRoom.maxOccupancy })
                      : t("tiles.units", { units: d.rooms.length }),
                  )}
                  <StayDoors
                    stay={{
                      bookingId: d.id,
                      propertyId: d.propertyId,
                      propertyTitle: d.propertyTitle,
                      timezone: d.timezone,
                      guest: firstName,
                    }}
                    state={v.wayIn.state}
                    codes={v.wayIn.codes}
                    closed={!live || nobodyCame || v.wayIn.over}
                    may={v.wayIn.may}
                  />
                </div>
                {/* agreed with this guest, or the house hours: the cleaning and the code follow */}
                <StayHours
                  key={`${d.checkInTime}-${d.checkOutTime}`}
                  row
                  propertyId={d.propertyId}
                  bookingId={d.id}
                  checkIn={d.checkInTime}
                  checkOut={d.checkOutTime}
                  house={d.houseTimes}
                  readOnly={!live || nobodyCame}
                />
                <Wishes
                  wishes={d.wishes}
                  name={firstName}
                  stay={where}
                  told={v.notes.some((n) => n.readers === "cleaners")}
                  canTell={v.mayNote && live && d.departureDate >= v.today}
                />
              </div>
            </Card>

            <Card
              className="max-lg:order-4"
              title={t("money.title")}
              actions={
                <BalanceChip
                  balance={money.balance}
                  currency={d.currency}
                  otaName={d.otaName}
                  t={t}
                  locale={locale}
                />
              }
            >
              <div className="flex flex-col gap-6">
                <Bill
                  detail={d}
                  money={money}
                  channel={ch.label}
                  nights={nights}
                  locale={locale}
                  t={t}
                  p={price}
                />
                {datesChange ? (
                  <div
                    className="rounded-control border border-accent/30 bg-accent-soft/50 px-4 py-3 text-[13px] text-accent-soft-foreground"
                    data-testid="dates-changed"
                  >
                    <strong>
                      {t("money.datesChanged", {
                        when: when(datesChange.at),
                        from: range(
                          datesChange.ev.from.arrival,
                          datesChange.ev.from.departure,
                          locale,
                        ),
                        to: range(datesChange.ev.to.arrival, datesChange.ev.to.departure, locale),
                      })}
                    </strong>{" "}
                    {t("money.nightsWent", {
                      from: cur(datesChange.from),
                      to: cur(d.totalAmountMinor),
                    })}{" "}
                    {d.paymentCollect === "ota"
                      ? t("money.otaPaysDifference", { channel: ch.label })
                      : t("money.restFollows")}
                  </div>
                ) : null}
                <InstrumentPanel
                  bookingId={d.id}
                  count={d.instruments.length}
                  label={t("revealInstrument", { n: d.instruments.length })}
                  currency={d.currency}
                  locale={locale}
                  words={{
                    expires: t("instrument.expires", { expiry: "{expiry}" }),
                    vcc: t("instrument.vcc", { amount: "{amount}", date: "{date}" }),
                  }}
                />
                <Payments
                  bookingId={d.id}
                  propertyId={d.propertyId}
                  guest={firstName}
                  hasEmail={d.guest?.hasEmail ?? false}
                  ahead={live && d.departureDate >= money.today}
                  parts={Object.fromEntries(
                    money.rules.map((r) => [
                      r.id,
                      partWords(r, money.rules.length === 1, plans, d.currency, locale),
                    ]),
                  )}
                  live={live}
                  collects={
                    direct
                      ? null
                      : {
                          by:
                            d.paymentCollect === "ota" || d.paymentCollect === "property"
                              ? d.paymentCollect
                              : "unknown",
                          text: [
                            d.paymentCollect === "ota"
                              ? t("paidAtOta", { ota: ch.label })
                              : t("money.paysYou", { channel: ch.label }),
                            ...(d.paymentType ? [t(`paymentTypes.${d.paymentType}`)] : []),
                          ].join(" · "),
                        }
                  }
                  money={money}
                />
                <Deposit
                  bookingId={d.id}
                  propertyId={d.propertyId}
                  guest={firstName}
                  hasEmail={d.guest?.hasEmail ?? false}
                  stay={{ arrival: d.arrivalDate, departure: d.departureDate }}
                  money={money}
                />
                <details id="folio" className="group border-t border-border pt-4">
                  <summary className="w-fit cursor-pointer text-sm font-semibold text-accent select-none">
                    {t("pay.bills")}
                  </summary>
                  <div className="mt-4">
                    <Bills
                      folios={v.folios}
                      bookingId={d.id}
                      propertyId={d.propertyId}
                      timeZone={d.timezone}
                      locale={locale}
                      t={t}
                      p={price}
                    />
                  </div>
                </details>
              </div>
            </Card>

            {convo !== undefined ? (
              <Card
                className="max-lg:order-5"
                title={t("conversation.title")}
                actions={
                  convo ? (
                    <Link
                      href={`/inbox?view=all&thread=${convo.threadId}`}
                      className="text-sm font-semibold text-accent hover:underline"
                    >
                      {t("conversation.openInInbox")}
                    </Link>
                  ) : null
                }
              >
                {convo && convo.messages.length > 0 ? (
                  <ol className="flex flex-col gap-3" data-testid="conversation">
                    {convo.messages.map((m) => (
                      <li
                        key={m.id}
                        className={cn(
                          "max-w-[80%] rounded-control px-3.5 py-2.5 text-sm",
                          m.direction === "inbound"
                            ? "self-start bg-default"
                            : "self-end bg-accent text-accent-foreground",
                        )}
                      >
                        <p className="whitespace-pre-wrap">{m.body}</p>
                        <p
                          className={cn(
                            "mt-1 text-[11px]",
                            m.direction === "inbound" ? "text-muted" : "opacity-80",
                          )}
                        >
                          {m.direction === "inbound"
                            ? firstName
                            : (m.author ?? t("conversation.you"))}{" "}
                          · {when(m.sentAt)}
                        </p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-muted">{t("conversation.empty")}</p>
                )}
                {convo ? (
                  <form action={sendReplyAction} className="mt-4 flex items-center gap-2">
                    <input type="hidden" name="threadId" value={convo.threadId} />
                    <input type="hidden" name="propertyId" value={convo.propertyId} />
                    <Input
                      name="body"
                      required
                      placeholder={t("conversation.replyTo", {
                        name: firstName,
                        channel: ch.label,
                      })}
                      aria-label={t("conversation.replyNamed", { name: firstName })}
                      className="flex-1"
                    />
                    <SubmitButton pendingLabel={t("conversation.sending")}>
                      {t("conversation.send")}
                    </SubmitButton>
                  </form>
                ) : null}
              </Card>
            ) : null}

            <Card
              id="rooms"
              className="max-lg:order-6"
              title={t("rooms.title")}
              actions={
                !isSingle && live && d.rooms.some((r) => !r.assignedUnitId) ? (
                  <form action={autoAssignAction}>
                    {hidden()}
                    <SubmitButton variant="secondary" size="sm">
                      {t("autoAssign")}
                    </SubmitButton>
                  </form>
                ) : null
              }
            >
              <div className="flex flex-col divide-y divide-border">
                {d.rooms.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-col gap-2 py-3 first:pt-0 text-sm"
                    data-testid="stay-room"
                  >
                    <p className="text-muted">
                      <Dotted
                        parts={[
                          <strong key="type" className="font-semibold text-foreground">
                            {r.roomTypeTitle ?? (
                              <span className="text-warning">
                                {t("stayStatus.needs_room_short")}
                              </span>
                            )}
                          </strong>,
                          r.ratePlanTitle,
                          partyWords(r.occupancy.adults, r.occupancy.children, t) +
                            (r.occupancy.ages?.length
                              ? ` (${t("rooms.ages", { ages: r.occupancy.ages.join(", ") })})`
                              : ""),
                        ]}
                      />
                    </p>
                    <ul
                      aria-label={t("rooms.nightPrices")}
                      className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5 text-xs"
                    >
                      {r.days.map((x) => (
                        <li key={x.date} className="rounded-lg bg-default px-2.5 py-1.5">
                          <span className="block text-muted">{day(x.date, locale)}</span>
                          <bdi dir="ltr" className="font-semibold tabular-nums">
                            {cur(Number(x.amountMinor))}
                          </bdi>
                        </li>
                      ))}
                    </ul>
                    {isSingle ? null : live && r.stayState !== "no_show" ? (
                      <StayRoom
                        propertyId={d.propertyId}
                        bookingRoomId={r.id}
                        guest={guestName}
                        units={v.units.filter((u) => u.roomTypeId === r.roomTypeId)}
                        unitId={r.assignedUnitId}
                        locked={r.roomLocked}
                      />
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Chip size="sm">{t(`rooms.state.${r.stayState}`)}</Chip>
                      {money.noShow[r.id] ? (
                        <form action={noShowAction}>
                          {hidden({ bookingRoomId: r.id })}
                          <ConfirmSubmit
                            variant="ghost"
                            tone="danger"
                            className="text-danger"
                            title={t("noShowTitle", { name: guestName })}
                            body={
                              <NoShowWords
                                cost={money.noShow[r.id]!}
                                name={firstName}
                                channel={ch.label}
                                tell={tellsChannel(r.id)}
                                leavesCode={leavesCode}
                                cur={cur}
                                t={t}
                              />
                            }
                            confirmLabel={t("noShowConfirm")}
                            cancelLabel={t("keepReservation")}
                            testId={`no-show-${r.id}`}
                          >
                            {t("noShow")}
                          </ConfirmSubmit>
                        </form>
                      ) : r.stayState === "no_show" && live && !channelKnows ? (
                        <form action={undoNoShowAction}>
                          {hidden({ bookingRoomId: r.id })}
                          <SubmitButton variant="ghost" size="sm" testId="undo-no-show">
                            {t("absent.undo")}
                          </SubmitButton>
                        </form>
                      ) : null}
                    </div>
                  </div>
                ))}
                {nobodyCame ? (
                  <div className="py-3">
                    <ToldNoShow {...told} />
                  </div>
                ) : null}
              </div>
              {terms.length > 0 ? (
                <div
                  className="mt-3 flex flex-col gap-1 border-t border-border pt-3 text-xs text-muted"
                  data-testid="channel-terms"
                >
                  {terms.map((line) => (
                    <p key={line} className="wrap-anywhere">
                      {line}
                    </p>
                  ))}
                </div>
              ) : null}
            </Card>

            {v.notes.length > 0 || v.mayNote ? (
              <Notes
                notes={v.notes.map((n) => ({ ...n, when: when(n.createdAt) }))}
                stay={where}
                can={v.mayNote}
                className="max-lg:order-7"
              />
            ) : null}
          </div>

          {/* ------------------------------------------------ side column */}
          <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
            <Card title={t("guest")} className="max-lg:order-3">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-bold text-accent-soft-foreground"
                >
                  {guestName
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((w) => w[0])
                    .join("")
                    .toUpperCase()}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold">{guestName}</p>
                  <p className="text-xs text-muted">
                    {[
                      d.guestStays > 0 ? t("guestCard.nthStay", { n: d.guestStays }) : null,
                      d.guest?.country ? countryName(d.guest.country, locale) : null,
                      d.guest?.language
                        ? t("guestCard.speaks", {
                            language: languageName(d.guest.language, locale),
                          })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
              </div>
              <dl className="mt-4 grid grid-cols-[max-content_1fr] items-baseline gap-x-6 gap-y-2 text-sm">
                {d.guest ? (
                  <GuestContact
                    bookingId={d.id}
                    guestId={d.guest.id}
                    has={{
                      email: d.guest.hasEmail,
                      phone: d.guest.hasPhone,
                      address: d.guest.hasAddress,
                    }}
                  />
                ) : null}
                <dt className="text-muted">{t("guestCard.portal")}</dt>
                <dd>
                  <OpenPortalButton bookingId={d.id} label={t("guestCard.openPortal")} />
                </dd>
                <dt className="text-muted">{t("guestCard.form")}</dt>
                <dd>
                  {form.kind === "done" ? (
                    <Chip color="success" size="sm">
                      {t("guestCard.formDone")}
                    </Chip>
                  ) : form.kind === "missing_guests" ? (
                    <Chip color="warning" size="sm">
                      {t("chips.formMissing", { n: form.missing })}
                    </Chip>
                  ) : (
                    <Chip size="sm">{t("guestCard.formNotStarted")}</Chip>
                  )}
                </dd>
              </dl>
            </Card>

            <Card
              title={t("actions.title")}
              // nobody came: what is left to do about it is under the room
              className={cn("max-lg:order-2", nobodyCame && "hidden")}
            >
              <div className="flex flex-col gap-2.5">
                {inHouseRoom ? (
                  <form action={stayStateAction}>
                    {hidden({ bookingRoomId: inHouseRoom.id, state: "checked_out" })}
                    <Button type="submit" fullWidth data-testid="check-out" data-hotkey="c">
                      {t("actions.checkOut")}
                      <Kbd>C</Kbd>
                    </Button>
                  </form>
                ) : expectedRoom && live ? (
                  <form action={stayStateAction}>
                    {hidden({ bookingRoomId: expectedRoom.id, state: "checked_in" })}
                    <Button
                      type="submit"
                      fullWidth
                      // before the day it is a way to be early, not the next thing to do
                      variant={d.arrivalDate <= v.today ? "primary" : "secondary"}
                      data-testid="check-in"
                      data-hotkey="c"
                    >
                      {t("actions.checkIn")}
                      <Kbd>C</Kbd>
                    </Button>
                  </form>
                ) : null}
                {canGo && may.move ? (
                  <LinkButton
                    href={`/reservations/${d.id}/move`}
                    fullWidth
                    data-testid="move-stay"
                    data-hotkey="m"
                  >
                    {t("actions.move")}
                    <Kbd>M</Kbd>
                  </LinkButton>
                ) : null}
                {direct && live && d.rooms.length > 0 && !nobodyCame ? (
                  <details className="group">
                    <summary
                      className={cn(buttonClasses("secondary", "md", undefined, true), "list-none")}
                      data-hotkey="d"
                      data-testid="change-dates"
                    >
                      {t("actions.changeDates")}
                      <Kbd>D</Kbd>
                    </summary>
                    <ChangeDates
                      propertyId={d.propertyId}
                      bookingRoomId={d.rooms[0]!.id}
                      now={{ from: d.rooms[0]!.checkinDate, to: d.rooms[0]!.checkoutDate }}
                    />
                  </details>
                ) : null}
                {direct && live && d.guest?.hasEmail && !nobodyCame ? (
                  <SendConfirmation bookingId={d.id} propertyId={d.propertyId} name={firstName} />
                ) : null}
                {live && !nobodyCame ? <ToldCard {...told} /> : null}
                {direct && live && !nobodyCame && !arrived ? (
                  <form action={cancelDirectBookingAction}>
                    {hidden()}
                    <ConfirmSubmit
                      size="md"
                      className="w-full"
                      title={t("cancelConfirmTitle")}
                      body={
                        <CancelWords
                          cost={money.cancel}
                          name={firstName}
                          canTell={Boolean(d.guest?.hasEmail)}
                          leavesCode={leavesCode}
                          cur={cur}
                          t={t}
                        />
                      }
                      confirmLabel={t("actions.cancel")}
                      cancelLabel={t("keepReservation")}
                      pendingLabel={t("cancelling")}
                      aria-label={t("cancelNamed", { name: guestName })}
                      testId="cancel-reservation"
                    >
                      {t("actions.cancel")}
                    </ConfirmSubmit>
                  </form>
                ) : null}
                {live && direct ? null : (
                  <Description>
                    {live
                      ? t("actions.otaNote", { channel: ch.label })
                      : t("actions.cancelledNote")}
                    {live && cancelsThere ? (
                      <span className="mt-1 block" data-testid="cancelling-there">
                        {cancelsThere}
                      </span>
                    ) : null}
                  </Description>
                )}
              </div>
            </Card>

            <Card title={t("timeline")} className="max-lg:order-8">
              <ol className="flex flex-col gap-3.5" data-testid="timeline">
                {timeline.map((e, i) => (
                  <li key={i} className="flex gap-3 text-sm">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-1.5 size-2 shrink-0 rounded-full",
                        e.accent ? "bg-accent" : "bg-muted/50",
                      )}
                    />
                    <span className="min-w-0">
                      <strong className="block font-semibold">{e.title}</strong>
                      <span className="text-xs text-muted">{e.sub}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </Card>

            <Card title={t("turnover.title")} className="max-lg:order-9">
              {v.tasks.length === 0 ? (
                <p className="text-sm text-muted">
                  {t(nobodyCame ? "turnover.nobodyCame" : "turnover.none")}
                </p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {v.tasks.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-2">
                      <Link href={`/operations?date=${x.date}`} className="hover:underline">
                        {x.arrivingBookingId === d.id && x.departingBookingId !== d.id
                          ? t("turnover.before")
                          : x.departingBookingId === d.id && x.arrivingBookingId !== d.id
                            ? t("turnover.after")
                            : t(`turnover.types.${x.type}`)}
                      </Link>
                      <Chip
                        size="sm"
                        color={
                          x.state === "done" || x.state === "inspected"
                            ? "success"
                            : x.assigneeName
                              ? "info"
                              : "warning"
                        }
                      >
                        {t(`turnover.states.${x.state}`)} ·{" "}
                        {day(x.date, locale).split(" ").slice(0, 1).join("")}{" "}
                        {x.windowFrom.slice(0, 5)}
                        {x.assigneeName ? ` · ${x.assigneeName}` : ` · ${t("turnover.nobody")}`}
                      </Chip>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      </div>
    </ClientMessages>
  );
}
