import {
  addressLine,
  answerAsks,
  composeAnswers,
  givenName,
  hasLeft,
  LocalDate,
  maskCredential,
  mayAnswerAlone,
  openDirect,
  pickGuide,
  soldHere,
  stayStands,
  triage,
  type AnswerCard,
  type AnswerOption,
  type Clock,
  type Crypto,
  type StayFacts,
  type Triage,
  type WayInFact,
} from "@pms/core";
import {
  asSystem,
  DrizzleAccessRepository,
  DrizzleAriStore,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  DrizzleRoomsRepository,
  rawRows,
  saveArrivalHour,
  sql,
  withoutTenant,
  type Db,
  type MessageRow,
  type PropertyRoomPlan,
  type ThreadDetail,
  type Tx,
} from "@pms/db";
import { guestAccess, isOff, type GuestAccess } from "./access.js";
import { freeForGuest } from "./availability.js";
import { eachOrg } from "./each-org.js";
import { deliverOutbound, type MessagingDeps } from "./messaging.js";
import { replyGlue, replyLanguage, sayToGuest, type ReplyLanguage } from "./reply-phrases.js";
import { datesDifference } from "./stay-change.js";

/**
 * The facts behind an answer, gathered for one conversation (spec 09 §9.2a): the guest's hours,
 * who sleeps in the room before and after, whether one more night is free and what it costs, how
 * many people fit, the guide in the guest's language and the answers the house always gives.
 * The rules are in `@pms/core` (`answerAsks`); this reads the database for them.
 */

const day = (iso: string, plus: number): string => LocalDate.parse(iso).plusDays(plus).toString();
const nights = (from: string, to: string): number =>
  LocalDate.parse(from).daysUntil(LocalDate.parse(to));

/** Rule messages ("we got your message") answer nobody; an automatic answer from the guide does. */
const answersGuest = (m: MessageRow): boolean =>
  m.kind === "guest_message" &&
  m.direction === "outbound" &&
  hasLeft(m) &&
  (m.authorType !== "automation" || m.assist?.automatic === true);

/** What the guest has written since our last answer, oldest first. */
export function waitingMessages(messages: readonly MessageRow[]): MessageRow[] {
  let from = 0;
  messages.forEach((m, i) => {
    if (answersGuest(m)) from = i + 1;
  });
  return messages
    .slice(from)
    .filter(
      (m) => m.kind === "guest_message" && m.direction === "inbound" && m.authorType === "guest",
    )
    .slice(-20);
}

interface RoomRow {
  id: string;
  roomTypeId: string | null;
  ratePlanId: string | null;
  from: string;
  to: string;
  occupancy: { adults?: number; children?: number } | null;
  amountMinor: number;
  sleeps: number | null;
}

/** A stay's room: its unit, or the room type itself when it has one room and nobody numbers it. */
const roomKey = (
  s: { unitId: string | null; roomTypeId: string | null },
  oneRoom: ReadonlySet<string>,
): string | null => (s.roomTypeId && oneRoom.has(s.roomTypeId) ? s.roomTypeId : s.unitId);

const channelNames: Record<string, string> = {
  bookingcom: "Booking.com",
  "booking.com": "Booking.com",
  booking_com: "Booking.com",
};

async function stayFacts(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  detail: ThreadDetail,
): Promise<StayFacts | null> {
  const booking = detail.booking;
  if (!booking) return null;
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const times = await ops.stayTimes(detail.propertyId, booking.id);
  const rooms = await rawRows<RoomRow>(
    tx,
    sql`select br.id, br.room_type_id as "roomTypeId", br.rate_plan_id as "ratePlanId", br.checkin_date::text as "from", br.checkout_date::text as "to",
        br.occupancy, br.amount_minor::float8 as "amountMinor", rt.max_occupancy as sleeps
      from booking_room br left join room_type rt on rt.id = br.room_type_id where br.booking_id = ${booking.id} order by br.id`,
  );
  const [b] = await rawRows<{ otaName: string | null }>(
    tx,
    sql`select ota_name as "otaName" from booking where id = ${booking.id}`,
  );
  const oneRoom = new Set(
    (
      await rawRows<{ id: string }>(
        tx,
        sql`select id from room_type where property_id = ${detail.propertyId} and count_of_rooms = 1`,
      )
    ).map((r) => r.id),
  );
  const plan = await new DrizzleRoomsRepository(tx).plan(
    detail.propertyId,
    day(booking.arrivalDate, -1),
    day(booking.departureDate, 1),
  );
  const mine = plan.stays.filter((s) => s.bookingId === booking.id);
  const hoursOf = async (bookingId: string) => ops.stayTimes(detail.propertyId, bookingId);
  const today = deps.clock.today(detail.timezone).toString();
  const otaName = b?.otaName ?? null;
  return {
    arrivalDate: booking.arrivalDate,
    departureDate: booking.departureDate,
    checkIn: times.checkIn,
    checkOut: times.checkOut,
    house: times.house,
    expected: booking.arrivalHour,
    before: await beside(plan, mine, oneRoom, booking.arrivalDate, "before", hoursOf),
    after: await beside(plan, mine, oneRoom, booking.departureDate, "after", hoursOf),
    extraNight: await extraNight(deps, tx, orgId, detail, rooms, soldHere(otaName)),
    guests: rooms.reduce(
      (n, r) => n + (r.occupancy?.adults ?? 0) + (r.occupancy?.children ?? 0),
      0,
    ),
    sleeps:
      rooms.length > 0 && rooms.every((r) => r.sleeps !== null)
        ? rooms.reduce((n, r) => n + (r.sleeps ?? 0), 0)
        : null,
    phase: stayStands(booking, today),
    channel: soldHere(otaName) ? null : (channelNames[(otaName ?? "").toLowerCase()] ?? otaName),
  };
}

/** Who is in the guest's rooms the night before they arrive, or arrives the day they leave. */
async function beside<S extends "before" | "after">(
  plan: PropertyRoomPlan,
  mine: PropertyRoomPlan["stays"],
  oneRoom: ReadonlySet<string>,
  date: string,
  side: S,
  hoursOf: (bookingId: string) => Promise<{ checkIn: string; checkOut: string }>,
): Promise<StayFacts[S]> {
  type Side = { state: string; leavesAt?: string; arrivesAt?: string };
  const touching = mine.filter((s) => (side === "before" ? s.from : s.to) === date);
  if (touching.length === 0) return { state: "unknown" } as StayFacts[S];
  let out: Side = { state: "free" };
  for (const s of touching) {
    const key = roomKey(s, oneRoom);
    if (key === null) return { state: "unknown" } as StayFacts[S];
    const other = plan.stays.find(
      (o) =>
        o.bookingId !== s.bookingId &&
        roomKey(o, oneRoom) === key &&
        (side === "before" ? o.to : o.from) === date,
    );
    if (other) {
      const hours = await hoursOf(other.bookingId);
      const at = side === "before" ? hours.checkOut : hours.checkIn;
      // several rooms: the promise holds for all of them, so the tightest one counts
      if (side === "before")
        out = {
          state: "leaving",
          leavesAt: out.leavesAt && out.leavesAt > at ? out.leavesAt : at,
        };
      else
        out = {
          state: "arriving",
          arrivesAt: out.arrivesAt && out.arrivesAt < at ? out.arrivesAt : at,
        };
      continue;
    }
    const night = side === "before" ? day(date, -1) : date;
    if (
      out.state === "free" &&
      s.unitId !== null &&
      plan.blocks.some((x) => x.unitId === s.unitId && x.from <= night && x.to > night)
    )
      out = { state: "blocked" };
  }
  return out as StayFacts[S];
}

/**
 * The night after the last one, in every room that leaves then: free on the calendar, and its
 * price. A guest who booked here is told what it adds to everything they pay, fees and taxes
 * inside; for a channel's guest the calendar's price is for the host to know.
 */
async function extraNight(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  detail: ThreadDetail,
  rooms: readonly RoomRow[],
  ours: boolean,
): Promise<StayFacts["extraNight"]> {
  const night = detail.booking!.departureDate;
  const leaving = rooms.filter((r) => r.to === night);
  if (leaving.length === 0 || leaving.some((r) => r.roomTypeId === null)) return null;
  const left = await new DrizzleAriStore(tx).roomsLeft(detail.propertyId, night, night);
  const nowMs = deps.clock.now().epochMilliseconds;
  const properties = new DrizzlePropertyRepository(tx, orgId);
  let priceMinor: number | null = 0;
  let reason: "closed" | "preparation" | null = null;
  for (const typeId of new Set(leaving.map((r) => r.roomTypeId!))) {
    const cell = left.find((n) => n.roomTypeId === typeId);
    // the calendar says nothing about that night: neither do we
    if (!cell) return null;
    const needed = leaving.filter((r) => r.roomTypeId === typeId).length;
    if (cell.available < needed) return { free: false, priceMinor: null, reason: "taken" };
    // kept: after this very stay, which moves along, or before the next guest, which does not
    if (cell.kept > 0) {
      const [mine] = await freeForGuest(
        tx,
        orgId,
        { propertyId: detail.propertyId, roomTypeId: typeId, from: night, to: night, nowMs },
        new Set(rooms.map((r) => r.id)),
      );
      if (mine && openDirect(mine) < needed) reason = "preparation";
    }
  }
  for (const r of leaving) {
    const [cell] = r.ratePlanId ? await properties.rateCells(r.ratePlanId, night, night) : [];
    if (cell?.values.stopSell) reason = "closed";
    const average = Math.round(Number(r.amountMinor) / Math.max(1, nights(r.from, r.to)));
    const price = cell?.values.rate ?? (average > 0 ? average : null);
    priceMinor = priceMinor === null || price === null ? null : priceMinor + price;
  }
  if (reason === "closed") return { free: false, priceMinor, reason };
  const answer = (minor: number | null): StayFacts["extraNight"] =>
    reason === null
      ? { free: true, priceMinor: minor }
      : { free: false, priceMinor: minor, reason };
  if (!ours || priceMinor === null) return answer(priceMinor);
  const [room] = rooms;
  // several rooms are priced one by one on the reservation: no single figure is promised here
  if (rooms.length !== 1 || !room) return answer(null);
  const days = await rawRows<{ date: string; amountMinor: number }>(
    tx,
    sql`select date::text as date, amount_minor::int as "amountMinor" from booking_room_day
        where booking_room_id = ${room.id} and status = 'confirmed' order by date`,
  );
  return answer(
    await datesDifference(deps, tx, orgId, {
      bookingId: detail.booking!.id,
      nightly: Object.fromEntries(
        days.map((d): [string, number] => [d.date, Number(d.amountMinor)]),
      ),
      rates: new Map([[night, priceMinor]]),
      from: room.from,
      to: day(night, 1),
    }),
  );
}

export interface AnswerChoice extends AnswerOption {
  /** The paragraph the guest would read, in `ThreadAnswers.language`. */
  text: string;
  /** The same in the language of whoever reads the inbox, when that is another one we write. */
  meaning?: string;
}
export interface ThreadAnswers {
  read: Triage;
  /** The language the reply is written in. */
  language: ReplyLanguage;
  /** What the guest writes in, when we have no sentences for it and answer in `language` instead. */
  unwritten: string | null;
  /** The guide that was quoted is in another language than the reply. */
  guideLocale: string | null;
  currency: string;
  /** The stay as the calendar knows it, for the panel beside the conversation. */
  stay: StayFacts | null;
  greeting: string;
  closing: string;
  cards: Array<Omit<AnswerCard, "options"> & { options: AnswerChoice[] }>;
  /** The reply made of the recommended answers; empty when a person has to decide first. */
  draft: string;
  /** Everything asked has an answer nobody needs to decide. */
  alone: boolean;
}

/** Everything a guest is waiting to hear, answered as far as we know it (spec 09 §9.2a). */
export async function answersFor(
  deps: { tx: Tx; orgId: string; crypto: Crypto; clock: Clock },
  detail: ThreadDetail,
  /** The language of the person reading along, so they know what they are about to send. */
  reader?: string | null,
  /** For somebody who may not see door codes: they stay covered, and no answer is made of them. */
  look: { covered?: boolean } = {},
): Promise<ThreadAnswers> {
  const { tx, orgId, crypto, clock } = deps;
  const waiting = waitingMessages(detail.messages);
  const read = triage(
    waiting.map((m) => m.body),
    { files: waiting.some((m) => m.attachments.length > 0) },
  );
  // "ok, 14h" says no language: then the one they wrote in before, then the booking's
  const wrote = read.language ?? detail.triage?.language ?? null;
  const guest = wrote ?? detail.guestLanguage;
  const language = replyLanguage(wrote, detail.guestLanguage);
  const repo = new DrizzleMessagingRepository(tx, orgId, crypto);
  const glue = replyGlue(language, givenName(detail.guestName));
  const empty: ThreadAnswers = {
    read,
    language,
    unwritten: guest && guest.slice(0, 2).toLowerCase() !== language ? guest : null,
    guideLocale: null,
    currency: detail.booking?.currency ?? "EUR",
    stay: await stayFacts({ crypto, clock }, tx, orgId, detail),
    greeting: glue.greeting,
    closing: glue.closing,
    cards: [],
    draft: "",
    alone: false,
  };
  if (read.asks.length === 0) return empty;
  // GUIDE-1: a guide still being written is quoted to nobody
  const guides = (
    await new DrizzleGuideRepository(tx, orgId).forProperty(detail.propertyId)
  ).filter((g) => g.published);
  const { houseAnswers } = await repo.inboxSettings(detail.propertyId);
  const { access, guideOpen } = await wayInOf(deps, detail, language);
  const guide = isOff(access) ? null : pickGuide(guides, language);
  const own = replyLanguage(reader, language);
  const say = (o: AnswerOption, to: ReplyLanguage): string =>
    [
      // the guide's own words, introduced by a sentence of ours when there is one
      ...(o.phrase
        ? [sayToGuest(o.phrase, o.params ?? {}, { language: to, currency: empty.currency })]
        : []),
      ...(o.text ? [o.text] : []),
    ].join("\n\n");
  const cards = answerAsks({
    asks: read.asks,
    stay: empty.stay,
    guide,
    accessOpen: guideOpen,
    wayIn: tellable(access, look.covered === true),
    address: read.asks.some((a) => a.kind === "address")
      ? await placeAddress(tx, detail.propertyId, language)
      : null,
    house: houseAnswers,
    phrases: glue,
  }).map((c) => ({
    ...c,
    options: c.options.map((o) => ({
      ...o,
      text: say(o, language),
      ...(own !== language && o.phrase ? { meaning: say(o, own) } : {}),
    })),
  }));
  const quoted = new Set(cards.flatMap((c) => c.options.flatMap((o) => o.quotes ?? [])));
  const foreign = quoted.has("guide") && guide !== null && guide.locale.slice(0, 2) !== language;
  const foreignNote = quoted.has("way_in") && access.state === "revealed" && access.foreign;
  return {
    ...empty,
    guideLocale: foreign ? guide.locale : null,
    cards,
    draft: composeAnswers(
      cards.flatMap((c) => c.options.filter((o) => o.recommended).map((o) => o.text)),
      glue,
      { problem: cards.some((c) => c.ask.kind === "problem") },
    ),
    alone: !foreign && !foreignNote && empty.unwritten === null && mayAnswerAlone(cards, read),
  };
}

/** The street and the town in one line; null while nobody has written the street down. */
async function placeAddress(tx: Tx, propertyId: string, language: string): Promise<string | null> {
  const [p] = await rawRows<{ address: Record<string, string> | null }>(
    tx,
    sql`select address from property where id = ${propertyId}`,
  );
  const { city: _town, postcode: _code, country: _land, ...where } = p?.address ?? {};
  // "Lisbon, Portugal" tells nobody where to go
  return Object.values(where).some((v) => v?.trim()) ? addressLine(p?.address, language) : null;
}

/** GUIDE-2: what is told in a conversation, and from when on, is what the guest's page shows. */
export async function wayInOf(
  deps: { tx: Tx; orgId: string; crypto: Crypto; clock: Clock },
  detail: ThreadDetail,
  language: string,
): Promise<{ access: GuestAccess; guideOpen: boolean }> {
  return detail.booking
    ? guestAccess(deps, deps.tx, deps.orgId, detail.booking.id, language)
    : { access: { state: "none" }, guideOpen: false };
}

function tellable(access: GuestAccess, covered: boolean): WayInFact | null {
  switch (access.state) {
    case "none":
    case "over":
      return null;
    case "hidden":
      return { state: "early" };
    case "waiting":
      return { state: "not_set" };
    case "revealed":
      return covered
        ? {
            state: "open",
            covered,
            codes: access.codes.map((c) => ({ ...c, code: maskCredential(c.code) })),
            // what the host says may hold the code of the street door
            note: null,
          }
        : { state: "open", codes: access.codes, note: access.note };
  }
}

/** Organizations with a reply due or a property that answers by itself, for the minute tick. */
export async function orgsWithInboxWork(db: Db, nowIso: string): Promise<string[]> {
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select org_id from message where delivery_state = 'scheduled' and scheduled_for <= ${nowIso}
        union select org_id from property where archived_at is null and (settings -> 'auto_answer' ->> 'on')::boolean is true`,
    ),
  );
  return rows.map((r) => r.org_id);
}

/**
 * The inbox's own minute (spec 09 §9.2a, §9.3): replies whose time has come go out, and questions
 * the guide or the house answers settle get their answer when nobody has replied in the minutes
 * the property chose. Anything with a decision, a problem or an upset guest waits for a person.
 */
export async function runInbox(
  deps: MessagingDeps,
  orgId: string,
): Promise<{ released: number; answered: number }> {
  const nowIso = deps.clock.now().toString();
  const out = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
    const released = await repo.releaseScheduled(nowIso);
    let answered = 0;
    for (const t of await repo.threadsForAutoAnswer(nowIso)) {
      const detail = await repo.detail(t.id, nowIso);
      if (!detail) continue;
      const a = await answersFor({ tx, orgId, crypto: deps.crypto, clock: deps.clock }, detail);
      if (!a.alone || a.draft === "") continue;
      const kinds: string[] = a.cards.map((c) => c.ask.kind);
      // asked again after an automatic answer: it did not help, so a person takes it
      const again = detail.messages.some(
        (m) => m.assist?.automatic && (m.assist.asks ?? []).some((k) => kinds.includes(k)),
      );
      if (again) continue;
      await repo.queueGuestMessage(t.id, {
        authorType: "automation",
        authorId: null,
        body: `${a.draft}\n\n${sayToGuest("automatic_note", {}, { language: a.language, currency: a.currency })}`,
        sentAt: nowIso,
        assist: { by: "guide", asks: kinds, automatic: true },
      });
      // the guest wrote when they come: it stands on the booking without anybody typing it (BK-12)
      const comes = a.cards.flatMap((c) => c.options).find((o) => o.recommended && o.expect);
      if (detail.booking && comes?.expect)
        await saveArrivalHour(tx, detail.booking.id, comes.expect);
      if (detail.booking && a.cards.some((c) => c.fact === "door_code"))
        await new DrizzleAccessRepository(tx, orgId, deps.crypto).markTold(detail.booking.id);
      answered++;
    }
    return { released, answered };
  });
  if (out.released + out.answered > 0) await deliverOutbound(deps, orgId);
  return out;
}

/** After an update of the word lists: conversations still waiting are read again. */
export async function refreshInboxReading(
  deps: Pick<MessagingDeps, "db" | "crypto" | "log">,
  version: number,
): Promise<number> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select distinct org_id from message_thread where state = 'open' and last_inbound_at is not null
        and (last_outbound_at is null or last_outbound_at < last_inbound_at) and coalesce((triage ->> 'v')::int, 0) < ${version}`,
    ),
  );
  const read = await eachOrg(
    deps.log,
    "messages.reread",
    orgs.map((o) => o.org_id),
    (orgId) =>
      asSystem(deps.db, orgId, (tx) =>
        new DrizzleMessagingRepository(tx, orgId, deps.crypto).refreshTriage(),
      ),
  );
  return read.reduce((n, k) => n + k, 0);
}
