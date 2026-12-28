import { cache, type ReactNode } from "react";
import Link from "@/components/link";
import { LinkedText } from "@/components/linked-text";
import { getLocale, getTranslations } from "next-intl/server";
import {
  bookingReference,
  cardRefusal,
  checkinFormState,
  nobodyCame,
  ownBooking,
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
  buttonClasses,
  cn,
  longLabel,
} from "@/components/ui";
import {
  asWritten,
  clock,
  day,
  dayInText,
  dayMonth,
  dayThere,
  dotted,
  exactMoney,
  instant,
  moment,
  money,
  nightsBetween,
  stay,
} from "@/lib/format";
import { codeName } from "@/lib/iso";
import { channelName } from "@/lib/channels";
import { guard } from "@/server/guard";
import { sendReplyAction, writeToGuestAction } from "../../inbox/inbox.actions";
import {
  acknowledgeAction,
  autoAssignAction,
  cancelDirectBookingAction,
  loadBookingConversation,
  loadReservation,
  revokeCredentialAction,
  stayStateAction,
  type BookingConversation,
} from "../reservations.actions";
import { StatusChip, partyWords } from "../words";
import { Absence } from "./absence";
import { ExpectedArrival } from "./arrival";
import { EndStayForm } from "./end-stay";
import { endingWords } from "./ending-words";
import { FolioOperations } from "./folio";
import { MoneyCard } from "./money-card";
import { Notes } from "./notes";
import { PriceLines } from "./price-lines";
import { CardTold, NoShowTold } from "./tell";
import { cancellingWords } from "./terms";
import { Wishes } from "./wishes";
import { ClashNote, MovedNoteCard } from "./move/notes";
import { placeName } from "@/lib/place-name";
import {
  AssignUnit,
  ChangeDatesForm,
  DoorCodeTile,
  GuestContact,
  InstrumentPanel,
  Kbd,
  OpenPortalButton,
  ReservationHotkeys,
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
 * the actions, a readable timeline and the turnover in the narrow one. Single keys C, D, $ and
 * O press the buttons that carry them.
 */
export default async function ReservationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // the reservation and its conversation are separate reads: fetch them together
  const [t, tm, told, locale, v, convo] = await Promise.all([
    getTranslations("reservations"),
    getTranslations("reservations.move"),
    getTranslations("reservations.tell"),
    getLocale(),
    reservation(id),
    // no `message:read` (or an impersonating operator): the card is left out, the page still works
    loadBookingConversation(id).catch(() => undefined) as Promise<
      BookingConversation | null | undefined
    >,
  ]);
  const d = v.detail;
  const { moves, moved, clash } = v.whereabouts;
  const channel = channelName(d.otaName, t("direct"));
  const direct = ownBooking(d.otaName);
  const lead = d.rooms[0]?.guestNames[0];
  const guestName = lead ? `${lead.name} ${lead.surname}`.trim() : (d.otaReservationCode ?? "—");
  const firstName = lead?.name ?? guestName;
  const ref = d.otaReservationCode ?? bookingReference(d.id);
  const isSingle = d.propertyKind === "single_unit";
  const nights = nightsBetween(d.arrivalDate, d.departureDate);
  const adults = d.rooms.reduce((a, r) => a + r.occupancy.adults, 0);
  const children = d.rooms.reduce((a, r) => a + r.occupancy.children, 0);
  const status = stayStatus({
    status: d.status,
    mappingState: d.mappingState,
    unassignedRooms: isSingle
      ? 0
      : d.rooms.filter((r) => !r.assignedUnitId && r.stayState !== "no_show").length,
    unacknowledged: d.unacknowledged,
    stayStates: d.rooms.map((r) => r.stayState),
  });
  const lines = v.folios.flatMap((f) => f.lines);
  const form = d.preCheckin
    ? checkinFormState({
        completedAt: d.preCheckin.completedAt,
        guestsListed: d.preCheckin.guests,
        guestsExpected: adults + children,
      })
    : checkinFormState({ completedAt: null, guestsListed: 0, guestsExpected: adults + children });
  const cur = (m: number) => money(m, d.currency, locale);
  // moments happen on the property's clock; a plain date stays the day it is
  const when = (iso: string) => {
    const at = instant(iso);
    const timed = iso.length > 10;
    const date = timed ? dayThere(at, d.timezone) : iso;
    const time = timed ? clock(at.toISOString(), d.timezone, locale) : "";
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
  const by = direct ? t("tl.byYou") : t("tl.by", { channel });
  const revText = (ev: RevisionEvent, at: string): [string, string] => {
    if (ev.kind === "booked") return [t("tl.booked"), dotted(locale, channel, when(at), ref)];
    if (ev.kind === "cancelled") return [t("tl.cancelled"), dotted(locale, by, when(at))];
    if (ev.kind === "dates_changed")
      return [
        t("tl.datesChanged", { range: range(ev.to.arrival, ev.to.departure, locale) }),
        dotted(
          locale,
          by,
          when(at),
          t("tl.was", { value: range(ev.from.arrival, ev.from.departure, locale) }),
        ),
      ];
    if (ev.kind === "guests_changed")
      return [
        t("tl.guestsChanged", { n: ev.to }),
        dotted(locale, by, when(at), t("tl.was", { value: ev.from })),
      ];
    if (ev.kind === "amount_changed")
      return [
        t("tl.totalChanged", { amount: cur(ev.toMinor) }),
        dotted(
          locale,
          by,
          when(at),
          ev.fromMinor !== null && t("tl.was", { value: cur(ev.fromMinor) }),
        ),
      ];
    if (ev.kind === "arrival_changed")
      return [
        t("tl.arrivalChanged", { time: ev.to }),
        dotted(locale, by, when(at), ev.from && t("tl.was", { value: ev.from })),
      ];
    if (ev.kind === "wishes_changed") return [t("tl.wishesChanged"), dotted(locale, by, when(at))];
    return [t("tl.updated"), dotted(locale, by, when(at))];
  };
  const eventBy = (e: (typeof d.events)[number]) => {
    // said by a change of the booking, when nobody here said so
    if (e.kind === "expected_again" && !e.byStaff) return by;
    if (e.kind === "paid" || e.kind === "gave_back") return t(`money.list.method.${e.detail}`);
    if (e.kind === "card_refused") return t(`money.refusal.${cardRefusal(e.detail ?? "")}`);
    if (["form_done", "card_came"].includes(e.kind) || (e.kind === "deposit_left" && !e.byStaff))
      return t("tl.guest");
    return t(e.byStaff ? "tl.staff" : "tl.automation");
  };
  // these are about one room, and name it when the booking has several
  const ofRoom = new Set(["no_show", "expected_again"]);
  const timeline = [
    ...revEvents.map(({ at, ev }) => {
      const [title, sub] = revText(ev, at);
      return { at, title, sub, accent: ev.kind !== "booked", first: ev.kind === "booked" };
    }),
    ...d.events.map((e) => ({
      at: e.at,
      title:
        e.kind === "message_sent"
          ? e.detail
            ? t("tl.messageSentNamed", { name: e.detail })
            : t("tl.messageSent")
          : t(`tl.${e.kind}`, {
              channel,
              amount: e.amountMinor === null ? "" : exactMoney(e.amountMinor, d.currency, locale),
            }),
      sub: dotted(locale, ofRoom.has(e.kind) && e.detail, eventBy(e), when(e.at)),
      accent: ofRoom.has(e.kind),
      first: false,
    })),
    ...moves.map((m) => ({
      at: m.at,
      title: t("tl.moved", { place: m.to.title }),
      sub: dotted(
        locale,
        m.byName ?? t("tl.byYou"),
        when(m.at),
        t("tl.was", { value: m.from.title }),
      ),
      accent: true,
      first: false,
    })),
  ].sort(
    (a, b) =>
      instant(b.at).getTime() - instant(a.at).getTime() ||
      // paid in the second it was booked: the booking still came first
      Number(a.first) - Number(b.first),
  );

  const latest = revEvents[revEvents.length - 1];
  const datesChange =
    latest && latest.ev.kind === "dates_changed" && chrono.length > 1
      ? { ev: latest.ev, at: latest.at, from: chrono[chrono.length - 2]!.amountMinor }
      : null;
  const firstRoom = d.rooms[0];
  // rooms alike are counted, not repeated
  const places = new Map<string, number>();
  for (const r of d.rooms) {
    const place = r.unitName ?? r.roomTypeTitle;
    if (place) places.set(place, (places.get(place) ?? 0) + 1);
  }
  const unitLabel =
    [...places].map(([place, n]) => (n > 1 ? `${n} × ${place}` : place)).join(", ") ||
    t("stayStatus.needs_room_short");
  const cred = v.credentials[0];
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
  const endingMoney = {
    currency: d.currency,
    paidMinor: v.money.paidMinor,
    cardMinor: v.money.back.cardMinor,
  };
  const disabledBtn = buttonClasses("secondary", "md", "cursor-not-allowed opacity-50", true);
  const open = v.open;
  const missed = nobodyCame(d.rooms.map((r) => r.stayState));
  // nobody comes any more, for whichever reason
  const off = d.status === "cancelled" || missed;
  // what they said stays open to change until they are here
  const awaited = !off && Boolean(expectedRoom) && d.departureDate >= v.today;
  type Room = (typeof d.rooms)[number];
  // two rooms alike are told apart by their place in the booking until each has a unit
  const roomName = (r: Room): string | null => {
    const alike = d.rooms.filter((x) => !x.unitName && x.roomTypeTitle === r.roomTypeTitle);
    return r.roomTypeTitle && !r.unitName && alike.length > 1
      ? t("rooms.nth", { room: r.roomTypeTitle, n: alike.indexOf(r) + 1, of: alike.length })
      : r.roomTypeTitle;
  };
  const absence = (r: Room, size: "sm" | "md") => {
    const own = r.guestNames[0];
    return (
      <Absence
        view={v}
        room={r}
        money={endingMoney}
        name={own ? `${own.name} ${own.surname}`.trim() : guestName}
        place={d.rooms.length > 1 ? (r.unitName ?? roomName(r) ?? t("tiles.room")) : null}
        channel={channel}
        size={size}
        t={t}
        locale={locale}
      />
    );
  };
  const telling = { view: v, name: firstName, channel, say: told, locale };
  const cancelsThere = cancellingWords(d.terms.cancelling, v.today, {
    say: (key, values) => t(`terms.${key}`, values),
    cash: (minor) => exactMoney(minor, d.currency, locale),
    on: (iso) => dayInText(iso, locale),
  });
  const tile = (label: string, value: string, sub: string, more?: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1 rounded-card border border-border p-4">
      <span className="text-xs font-semibold text-muted">{label}</span>
      <strong
        title={value}
        className={cn(
          "font-display font-bold tracking-tight",
          // "Thu 14" fits on one line at full size; Arabic writes the weekday out
          value.length > 8 ? "line-clamp-2 text-lg leading-tight" : "truncate text-2xl",
        )}
      >
        {value}
      </strong>
      <span className="text-xs text-muted">{sub}</span>
      {more}
    </div>
  );

  return (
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
          open={open.move}
          t={tm}
          locale={locale}
        />
      ) : null}
      {moved && !off ? (
        <MovedNoteCard
          moved={moved}
          bookingId={d.id}
          propertyId={d.propertyId}
          here={
            firstRoom
              ? placeName({
                  propertyTitle: d.propertyTitle,
                  roomTypeTitle: firstRoom.roomTypeTitle ?? "",
                })
              : d.propertyTitle
          }
          otaName={d.otaName}
          direct={direct}
          name={firstName}
          canMoveBack={open.move && v.can.move}
          when={when}
          t={tm}
        />
      ) : null}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,27rem)]">
        {/* On a phone the two columns are one, in the order a colleague needs it: who comes and when,
            how to reach them, the money, then what to do. `contents` lets the cards mix. */}
        {/* ------------------------------------------------ main column */}
        <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
          <Card
            className="max-lg:order-1"
            title={d.propertyTitle}
            description={dotted(
              locale,
              stay(d.arrivalDate, d.departureDate, locale),
              t("nights", { n: nights }),
              partyWords(adults, children, t),
            )}
          >
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip status={status} t={t} />
                <Chip>
                  {channel}
                  {d.otaReservationCode ? ` · ${d.otaReservationCode}` : ""}
                </Chip>
                {d.revisions.length > 1 && d.revisions[0] ? (
                  <Chip color="info">
                    {direct
                      ? t("chips.updatedByYou", { when: when(d.revisions[0].insertedAt) })
                      : t("chips.updatedBy", {
                          channel,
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
              <div className="@container">
                <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
                  {tile(
                    t("tiles.checkIn"),
                    day(d.arrivalDate, locale).split(" ").slice(0, 2).join(" "),
                    t("tiles.from", { time: d.checkInTime }),
                    d.arrivalHour || (awaited && v.can.note) ? (
                      <ExpectedArrival
                        bookingId={d.id}
                        propertyId={d.propertyId}
                        hour={d.arrivalHour}
                        can={awaited && v.can.note}
                        words={{
                          expected: t("arrival.expected", { time: d.arrivalHour ?? "" }),
                          early:
                            awaited && d.arrivalHour && d.arrivalHour < d.checkInTime
                              ? t("arrival.early")
                              : null,
                          ask: t("arrival.ask"),
                          change: t("arrival.change"),
                          label: t("arrival.label"),
                          save: t("arrival.save"),
                          saving: t("arrival.saving"),
                          cancel: t("arrival.cancel"),
                          saved: t("arrival.saved"),
                        }}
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
                  <DoorCodeTile
                    bookingId={d.id}
                    propertyId={d.propertyId}
                    open={open.code}
                    credential={
                      cred
                        ? {
                            id: cred.id,
                            valueMasked: cred.valueMasked,
                            validity: t("tiles.validity", {
                              from: moment(cred.validFrom, d.timezone, locale),
                              to: moment(cred.validTo, d.timezone, locale),
                            }),
                          }
                        : null
                    }
                    labels={{
                      title: t("tiles.doorCode"),
                      issue: t("issueCode"),
                      reveal: t("reveal"),
                      notIssued: t(off ? "tiles.noCode" : "tiles.notIssued"),
                      validity: t("tiles.validity", { from: "{from}", to: "{to}" }),
                      kind: t("tiles.accessKind"),
                      kinds: {
                        door_code: t("rooms.credential.door_code"),
                        smart_lock: t("rooms.credential.smart_lock"),
                        lockbox: t("rooms.credential.lockbox"),
                        key_handover: t("rooms.credential.key_handover"),
                      },
                    }}
                    locale={locale}
                    timeZone={d.timezone}
                  />
                </div>
              </div>
              <Wishes
                wishes={d.wishes}
                name={firstName}
                bookingId={d.id}
                propertyId={d.propertyId}
                told={v.notes.some((n) => n.readers === "cleaners")}
                canTell={v.can.note && !off && d.departureDate >= v.today}
                t={t}
              />
            </div>
          </Card>

          <MoneyCard
            className="max-lg:order-3"
            money={v.money}
            stay={{ bookingId: d.id, propertyId: d.propertyId }}
            name={firstName}
            channel={channel}
            payout={d.paymentCollect === "ota" ? d.paymentType : null}
            rights={v.can}
            folios={v.folios}
            price={
              <div className="flex flex-col gap-3">
                <PriceLines
                  detail={d}
                  nights={nights}
                  channel={channel}
                  lines={lines}
                  billMinor={v.money.billMinor}
                  unusedMinor={v.money.unusedMinor}
                  t={t}
                  locale={locale}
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
                    {t("money.totalWent", {
                      from: cur(datesChange.from),
                      to: cur(d.totalAmountMinor),
                    })}{" "}
                    {d.paymentCollect === "ota"
                      ? t("money.otaPaysDifference", { channel })
                      : t("money.balanceRecomputed")}
                  </div>
                ) : null}
                <CardTold {...telling}>
                  <InstrumentPanel
                    bookingId={d.id}
                    count={d.instruments.length}
                    label={t("revealInstrument", { channel })}
                    currency={d.currency}
                    locale={locale}
                    words={{
                      expires: t("instrument.expires", { expiry: "{expiry}" }),
                      vcc: t("instrument.vcc", { amount: "{amount}", date: "{date}" }),
                      refused: t("tell.card.refused"),
                    }}
                  />
                </CardTold>
              </div>
            }
          >
            <details id="folio" className="border-t border-border pt-4">
              <summary
                className="cursor-pointer text-sm font-semibold text-accent hover:underline"
                data-testid="charges"
              >
                {t("money.charges")}
              </summary>
              <div className="mt-4">
                <FolioOperations
                  folios={v.folios}
                  bookingId={d.id}
                  propertyId={d.propertyId}
                  arrivalDate={d.arrivalDate}
                  today={v.today}
                  can={v.can}
                  locale={locale}
                  t={t}
                />
              </div>
            </details>
          </MoneyCard>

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
                      <p className="as-written wrap-break-word whitespace-pre-wrap">
                        <LinkedText>{m.body}</LinkedText>
                      </p>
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
              {convo ? null : (
                <form action={writeToGuestAction} className="mt-3">
                  <input type="hidden" name="bookingId" value={d.id} />
                  <input type="hidden" name="propertyId" value={d.propertyId} />
                  <SubmitButton variant="secondary" testId="write-to-guest" className={longLabel}>
                    {t("conversation.start", { name: firstName })}
                  </SubmitButton>
                </form>
              )}
              {convo ? (
                <form action={sendReplyAction} className="mt-4 flex items-center gap-2">
                  <input type="hidden" name="threadId" value={convo.threadId} />
                  <input type="hidden" name="propertyId" value={convo.propertyId} />
                  <Input
                    name="body"
                    required
                    placeholder={t("conversation.replyTo", { name: firstName, channel: channel })}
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
              !isSingle && open.move ? (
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
                  <p className="font-semibold">
                    {roomName(r) ?? (
                      <span className="text-warning">{t("stayStatus.needs_room_short")}</span>
                    )}
                    {r.ratePlanTitle ? (
                      <span className="font-normal text-muted">
                        {" · "}
                        <bdi>{r.ratePlanTitle}</bdi>
                      </span>
                    ) : null}
                    <span className="font-normal text-muted">
                      {" · "}
                      <bdi>
                        {partyWords(r.occupancy.adults, r.occupancy.children, t)}
                        {r.occupancy.ages?.length
                          ? ` (${t("rooms.ages", { ages: r.occupancy.ages.join(", ") })})`
                          : ""}
                      </bdi>
                    </span>
                  </p>
                  <p className="text-xs text-muted">
                    {dotted(
                      locale,
                      ...r.days.map((x) => `${day(x.date, locale)} ${cur(Number(x.amountMinor))}`),
                    )}
                  </p>
                  {!isSingle && (!open.move || r.stayState === "no_show") ? (
                    <p className="text-xs text-muted">{r.unitName ?? t("rooms.noUnit")}</p>
                  ) : !isSingle ? (
                    <AssignUnit
                      bookingId={d.id}
                      propertyId={d.propertyId}
                      bookingRoomId={r.id}
                      unitId={r.assignedUnitId}
                      units={(v.units.get(r.id) ?? []).map((u) => ({
                        id: u.id,
                        free: u.free,
                        label: u.free ? u.name : `${u.name} · ${u.guest ?? t("rooms.taken")}`,
                      }))}
                      labels={{
                        unit: t("rooms.unit"),
                        none: t("rooms.noUnit"),
                        go: r.assignedUnitId ? t("rooms.move") : t("assign"),
                      }}
                    />
                  ) : open.move ? (
                    <p className="text-xs text-muted">{t("singleUnitNoAssign")}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 text-xs empty:hidden">
                    {d.status === "cancelled" && r.stayState !== "no_show" ? null : (
                      <Chip size="sm" color={r.stayState === "no_show" ? "danger" : "default"}>
                        {t(`rooms.state.${r.stayState}`)}
                      </Chip>
                    )}
                    {/* one room: it stands with the other actions */}
                    {d.rooms.length > 1 ? absence(r, "sm") : null}
                  </div>
                </div>
              ))}
            </div>
            {d.terms.meals.length > 0 ? (
              <p className="mt-2 text-xs text-muted" data-testid="meals">
                {t("terms.meals", { channel, text: asWritten(locale, d.terms.meals.join(" ")) })}
              </p>
            ) : null}
            {v.credentials.length > 0 ? (
              <div className="mt-2 border-t border-border pt-3 text-sm">
                <p className="mb-1 font-semibold">{t("access")}</p>
                <ul className="flex flex-col gap-1 text-xs text-muted">
                  {v.credentials.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{c.valueMasked}</span> ·{" "}
                      {t(`rooms.credential.${c.type}`)} ·{" "}
                      {c.revokeAfter
                        ? t("rooms.endsTonight", {
                            time: moment(c.revokeAfter, d.timezone, locale),
                          })
                        : `${t("tiles.validity", {
                            from: moment(c.validFrom, d.timezone, locale),
                            to: moment(c.validTo, d.timezone, locale),
                          })} · ${t(`rooms.delivery.${c.deliveryState}`)}`}
                      <form action={revokeCredentialAction}>
                        {hidden({ credentialId: c.id })}
                        <ConfirmSubmit
                          variant="ghost"
                          className="h-auto px-0 text-danger underline"
                          title={t("revokeTitle", { code: c.valueMasked })}
                          body={t("revokeBody")}
                          confirmLabel={t("revokeConfirm")}
                          cancelLabel={t("revokeKeep")}
                          aria-label={t("revokeNamed", { code: c.valueMasked })}
                        >
                          {t("revoke")}
                        </ConfirmSubmit>
                      </form>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>

          {v.notes.length > 0 || v.can.note ? (
            <Notes
              notes={v.notes}
              bookingId={d.id}
              propertyId={d.propertyId}
              can={v.can.note}
              when={when}
              t={t}
              className="max-lg:order-8"
            />
          ) : null}
        </div>

        {/* ------------------------------------------------ side column */}
        <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
          <Card title={t("guest")} className="max-lg:order-2">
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
                  {dotted(
                    locale,
                    d.guestStays > 0 && t("guestCard.nthStay", { n: d.guestStays }),
                    d.guest?.country && codeName("region", d.guest.country, locale),
                    d.guest?.language &&
                      t("guestCard.speaks", {
                        language: codeName("language", d.guest.language, locale),
                      }),
                  )}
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
                  labels={{
                    email: t("guestCard.email"),
                    phone: t("guestCard.phone"),
                    address: t("guestCard.address"),
                    company: t("guestCard.company"),
                    onFile: t("guestCard.onFile"),
                    none: "—",
                    reveal: t("guestCard.show"),
                    revealedFor: t.raw("guestCard.revealedFor") as string,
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

          <Card title={t("actions.title")} className="max-lg:order-4">
            <div className="flex flex-col gap-2.5">
              {inHouseRoom ? (
                <form action={stayStateAction}>
                  {hidden({ bookingRoomId: inHouseRoom.id, state: "checked_out" })}
                  <Button
                    type="submit"
                    fullWidth
                    variant={d.departureDate <= v.today ? "primary" : "secondary"}
                    data-testid="check-out"
                    data-hotkey="c"
                  >
                    {t("actions.checkOut")}
                    <Kbd>C</Kbd>
                  </Button>
                </form>
              ) : expectedRoom && d.status !== "cancelled" ? (
                <form action={stayStateAction}>
                  {hidden({ bookingRoomId: expectedRoom.id, state: "checked_in" })}
                  <Button
                    type="submit"
                    fullWidth
                    variant={d.arrivalDate <= v.today ? "primary" : "secondary"}
                    data-testid="check-in"
                    data-hotkey="c"
                  >
                    {t("actions.checkIn")}
                    <Kbd>C</Kbd>
                  </Button>
                </form>
              ) : null}
              {open.move ? (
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
              {!open.dates ? null : direct ? (
                <details className="group">
                  <summary
                    className={cn(buttonClasses("secondary", "md", undefined, true), "list-none")}
                    data-hotkey="d"
                    data-testid="change-dates"
                  >
                    {t("actions.changeDates")}
                    <Kbd>D</Kbd>
                  </summary>
                  <ChangeDatesForm
                    bookingId={d.id}
                    propertyId={d.propertyId}
                    arrivalDate={d.arrivalDate}
                    departureDate={d.departureDate}
                    labels={{
                      checkIn: t("tiles.checkIn"),
                      checkOut: t("tiles.checkOut"),
                      hint: t("actions.changeDatesHint"),
                      save: t("actions.saveDates"),
                      saving: t("actions.savingDates"),
                    }}
                  />
                </details>
              ) : (
                <div className="flex flex-col gap-1">
                  <span
                    className={disabledBtn}
                    aria-disabled="true"
                    data-hotkey="d"
                    aria-describedby="dates-why"
                  >
                    {t("actions.changeDates")}
                    <Kbd>D</Kbd>
                  </span>
                  {/* why it is off, in words on the page, not only in a hover title */}
                  <Description id="dates-why">{t("actions.otaNote", { channel })}</Description>
                </div>
              )}
              {firstRoom && d.rooms.length === 1 ? absence(firstRoom, "md") : null}
              {missed ? <NoShowTold {...telling} guest={guestName} /> : null}
              {!open.cancel ? (
                // on its last day a channel's stay has its own note above: longer is agreed there
                open.dates && !direct ? null : (
                  <p className="text-sm text-muted" data-testid="stay-closed">
                    {t(
                      d.status === "cancelled"
                        ? "actions.cancelledNote"
                        : missed
                          ? "actions.nobodyCame"
                          : open.dates
                            ? "actions.nightsOver"
                            : "actions.overNote",
                    )}
                  </p>
                )
              ) : v.cancelling && v.can.cancel ? (
                <EndStayForm
                  action={cancelDirectBookingAction}
                  hidden={{ bookingId: d.id, propertyId: d.propertyId }}
                  ending={v.cancelling}
                  money={endingMoney}
                  words={endingWords({ t, currency: d.currency, channel, locale }, v.cancelling, {
                    title: t("cancelConfirmTitle"),
                    effects: [t("cancelConfirmBody")],
                    trigger: t("actions.cancel"),
                    confirm: t("actions.cancel"),
                    pending: t("cancelling"),
                    done: t("ending.cancelled"),
                    fee: t("ending.cancelFee", { currency: d.currency }),
                  })}
                  locale={locale}
                  size="md"
                  testId="cancel-reservation"
                  label={t("cancelNamed", { name: guestName })}
                />
              ) : (
                <span
                  className={cn(disabledBtn, "text-danger")}
                  aria-disabled="true"
                  aria-describedby="cancel-effects"
                >
                  {t("actions.cancel")}
                </span>
              )}
              {open.cancel ? (
                <Description id="cancel-effects">
                  {direct ? t("cancelSideEffects") : t("actions.otaCancel", { channel })}
                  {!direct && cancelsThere ? (
                    <span className="mt-1 block" data-testid="cancelling-there">
                      {cancelsThere}
                    </span>
                  ) : null}
                </Description>
              ) : null}
            </div>
          </Card>

          <Card title={t("timeline")} className="max-lg:order-9">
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
                    <span className="block text-xs text-muted first-letter:uppercase">{e.sub}</span>
                  </span>
                </li>
              ))}
            </ol>
          </Card>

          <Card title={t("turnover.title")} className="max-lg:order-7">
            {v.tasks.length === 0 ? (
              <p className="text-sm text-muted">{t(off ? "turnover.off" : "turnover.none")}</p>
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
  );
}
