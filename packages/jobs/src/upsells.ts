import {
  byCharacter,
  canMoveExtra,
  channelKey,
  channelTitle,
  chosenOption,
  directBookingChange,
  Id,
  LocalDate,
  outOfTotal,
  type BookingRevisionPayload,
  type Clock,
  type Crypto,
  type ExtraState,
  type LockProvider,
  type OfferChoice,
  type OfferPrice,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  enqueueOutbox,
  listingToday,
  rawRows,
  sql,
  type OfferStayRow,
  type StayExtraRow,
  type Tx,
} from "@pms/db";
import { autopilotPhrases } from "./autopilot-phrases.js";
import { recomputeAvailability } from "./availability.js";
import { applyDirectRevision } from "./booking-engine.js";
import { guestDay, guestMoney, guestTime } from "./guest-format.js";
import { notifyTeam } from "./notifications.js";
import { followStay } from "./operations.js";
import { guestLanguageOf, stayExtraPhrases } from "./stay-extra-phrases.js";
import {
  extrasOpen,
  extraTotal,
  momentIn,
  propertyOf,
  stayExtraRepo as repoOf,
  stayExtras,
  wishOf,
} from "./stay-offers.js";

/**
 * Taking, answering and undoing what guests add to a stay (spec 10 §10.5a). Everything runs in
 * the caller's transaction under one lock per property: the offer is worked out again before
 * it is agreed, and the bill, the calendar, the door code and the clean change with it or not
 * at all.
 */
export interface StayExtraDeps {
  clock: Clock;
  crypto: Crypto;
  lock: LockProvider;
}

export type StayExtraProblem =
  "not_found" | "not_offered" | "already" | "answered" | "several_rooms" | "amount";

export class StayExtraError extends Error {
  constructor(
    readonly code: StayExtraProblem,
    message: string,
  ) {
    super(message);
    this.name = "StayExtraError";
  }
}

export type ExtraWish = OfferChoice | { kind: "extra"; extraId: string; quantity: number };

export interface OrderInput {
  bookingId: string;
  wish: ExtraWish;
  source: "guest" | "staff" | "api";
  userId?: string | null;
  /** The team can agree on another price, taxes included, or none. Never taken from a guest. */
  amountMinor?: number | null;
  /** False when the guest already knows, on the phone or at the door. */
  tellGuest?: boolean;
}

/** Takes an order: agreed at once where the host allows it, else left for the host to answer. */
export async function orderStayExtra(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  input: OrderInput,
): Promise<{ id: string; state: ExtraState }> {
  const repo = repoOf(deps, tx, orgId);
  const [propertyId] = await propertyOf(tx, input.bookingId);
  if (!propertyId) throw new StayExtraError("not_found", "This booking has no property yet");
  await repo.lock(propertyId);
  const team = input.source !== "guest";
  const view = await stayExtras(deps, tx, orgId, input.bookingId, team ? "team" : "guest");
  if (!view) throw new StayExtraError("not_found", "Booking not found");
  const { taxes } = view.row.stay;
  const priced = (offered: OfferPrice, added = 0) => {
    const own = team ? (input.amountMinor ?? null) : null;
    if (own !== null && (!Number.isSafeInteger(own) || own < 0))
      throw new StayExtraError("amount", "A price cannot be negative");
    const p =
      own === null || own === offered.minor
        ? offered
        : outOfTotal(own, taxes, { nights: view.row.nights, added });
    return { amountMinor: p.minor, vatMinor: p.vatMinor, cityTaxMinor: p.cityTaxMinor };
  };
  const base = {
    id: Id.next(),
    propertyId,
    bookingId: input.bookingId,
    currency: view.row.stay.currency,
    source: input.source,
    requestedAt: deps.clock.now().toString(),
    state: "requested" as const,
  };
  const wish = input.wish;
  let ask: boolean;
  if (wish.kind === "extra") {
    const own = await hostExtra(deps, tx, orgId, propertyId, wish.extraId);
    if (!own || !extrasOpen(view))
      throw new StayExtraError("not_offered", "This extra is not offered for the stay");
    const quantity = Math.min(20, Math.max(1, Math.trunc(wish.quantity)));
    ask = !team && own.needsConfirmation;
    await repo.insert({
      ...base,
      kind: "extra",
      extraId: own.id,
      name: own.name,
      quantity,
      ...priced(extraTotal(own, view.row, quantity)),
    });
  } else {
    const taken = view.offers.find((o) => o.kind === wish.kind);
    if (taken?.state === "closed" && taken.why.kind === "agreed")
      throw new StayExtraError("already", "A time is already agreed for this day");
    const chosen = chosenOption(view.offers, wish);
    if (!chosen) throw new StayExtraError("not_offered", "This is no longer possible for the stay");
    if (chosen.kind === "extra_night") {
      // a booking of a channel changes there; the team does that on the channel, not here
      if (team && chosen.channel !== null)
        throw new StayExtraError("not_offered", "The channel changes the dates of its bookings");
      const waiting = view.extras.find((e) => e.kind === "extra_night" && e.state === "requested");
      if (waiting) await repo.update(waiting.id, { state: "withdrawn" });
      ask = chosen.ask;
      await repo.insert({
        ...base,
        kind: "extra_night",
        quantity: chosen.option.nights,
        // the day it joins the stay on: once the stay moved, the wish is void
        day:
          chosen.option.side === "before" ? view.row.stay.arrivalDate : view.row.stay.departureDate,
        side: chosen.option.side,
        nightly: { ...chosen.option.nightly },
        ...priced(chosen.option, chosen.option.nights),
      });
    } else {
      const same = view.extras.find(
        (e) =>
          e.kind === chosen.kind &&
          e.day === chosen.day &&
          (e.state === "requested" || e.state === "confirmed"),
      );
      if (same?.state === "confirmed") await undo(deps, tx, orgId, same, "cancelled", input.userId);
      else if (same) await repo.update(same.id, { state: "withdrawn" });
      ask = chosen.ask;
      await repo.insert({
        ...base,
        kind: chosen.kind,
        day: chosen.day,
        time: chosen.option.time,
        closesNight: chosen.option.closesNight,
        ...priced(chosen.option),
      });
    }
  }
  const order = (await repo.get(base.id))!;
  if (ask) {
    await tellTeam(deps, tx, orgId, order, "extra_requested");
    return { id: order.id, state: "requested" };
  }
  await confirm(deps, tx, orgId, order, view.row, input.userId ?? null);
  if (input.tellGuest !== false) await tellGuest(deps, tx, orgId, order, "confirmed", input.userId);
  if (input.source === "guest") await tellTeam(deps, tx, orgId, order, "extra_agreed");
  return { id: order.id, state: "confirmed" };
}

async function hostExtra(
  deps: Pick<StayExtraDeps, "crypto">,
  tx: Tx,
  orgId: string,
  propertyId: string,
  extraId: string,
) {
  const list = await new DrizzleBookingEngineRepository(tx, orgId, deps.crypto).extras(propertyId);
  return list.find((e) => e.id === extraId && e.active);
}

/** The host's yes or no. A yes is checked again: other guests may have booked since. */
export async function answerStayExtra(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  input: { id: string; yes: boolean; userId?: string | null; tellGuest?: boolean },
): Promise<StayExtraRow> {
  const repo = repoOf(deps, tx, orgId);
  const seen = await repo.get(input.id);
  if (!seen) throw new StayExtraError("not_found", "Request not found");
  await repo.lock(seen.propertyId);
  const order = (await repo.get(input.id))!;
  if (!canMoveExtra(order.state, input.yes ? "confirmed" : "declined"))
    throw new StayExtraError("answered", "This request was already answered");
  if (!input.yes) {
    await repo.update(order.id, {
      state: "declined",
      decidedAt: deps.clock.now().toString(),
      decidedBy: input.userId ?? null,
    });
  } else {
    const view = await stayExtras(deps, tx, orgId, order.bookingId, "team");
    const chosen = view && order.kind !== "extra" ? chosenOption(view.offers, wishOf(order)) : null;
    if (!view || (order.kind !== "extra" && !chosen))
      throw new StayExtraError("not_offered", "This is no longer possible for the stay");
    // what the guest saw is what they pay; whether the night has to close is decided now
    if (
      chosen &&
      chosen.kind !== "extra_night" &&
      chosen.option.closesNight !== order.closesNight
    ) {
      order.closesNight = chosen.option.closesNight;
      await repo.update(order.id, { closesNight: order.closesNight });
    }
    await confirm(deps, tx, orgId, order, view.row, input.userId ?? null);
  }
  if (input.tellGuest !== false)
    await tellGuest(
      deps,
      tx,
      orgId,
      order,
      input.yes ? "confirmed" : "declined",
      input.userId ?? null,
    );
  return (await repo.get(order.id))!;
}

/** The guest takes a request back before it was answered. */
export async function withdrawStayExtra(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  id: string,
): Promise<void> {
  const repo = repoOf(deps, tx, orgId);
  const order = await repo.get(id);
  if (!order || order.bookingId !== bookingId)
    throw new StayExtraError("not_found", "Request not found");
  if (!canMoveExtra(order.state, "withdrawn"))
    throw new StayExtraError("answered", "This request was already answered");
  await repo.update(id, { state: "withdrawn", decidedAt: deps.clock.now().toString() });
}

/** The team calls off something that was agreed: the bill, the calendar and the code go back. */
export async function cancelStayExtra(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  input: { id: string; userId?: string | null; tellGuest?: boolean },
): Promise<StayExtraRow> {
  const repo = repoOf(deps, tx, orgId);
  const seen = await repo.get(input.id);
  if (!seen) throw new StayExtraError("not_found", "Order not found");
  await repo.lock(seen.propertyId);
  const order = (await repo.get(input.id))!;
  if (!canMoveExtra(order.state, "cancelled"))
    throw new StayExtraError("answered", "This order is not active");
  if (order.kind === "extra_night")
    throw new StayExtraError("not_offered", "Change the dates of the booking instead");
  await undo(deps, tx, orgId, order, "cancelled", input.userId);
  if (input.tellGuest !== false)
    await tellGuest(deps, tx, orgId, order, "cancelled", input.userId ?? null);
  return (await repo.get(order.id))!;
}

/**
 * After a booking changed (UP-6): hours agreed for a day the stay no longer begins or ends on
 * fall away with their price and the night they closed; everything does when it is cancelled.
 */
export async function lapseStayExtras(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<number> {
  const repo = repoOf(deps, tx, orgId);
  const live = (await repo.forBooking(bookingId)).filter(
    (e) => e.state === "requested" || e.state === "confirmed",
  );
  let n = 0;
  for (const e of live) {
    const cancelled = e.bookingStatus === "cancelled";
    if (e.kind === "extra_night") {
      if (e.state !== "requested") continue;
      const asked = Object.keys(e.nightly ?? {}).sort(byCharacter);
      const covered =
        asked.length > 0 &&
        e.arrivalDate <= asked[0]! &&
        LocalDate.parse(asked.at(-1)!).plusDays(1).toString() <= e.departureDate;
      const moved = e.day !== (e.side === "before" ? e.arrivalDate : e.departureDate);
      if (!cancelled && !covered && !moved) continue;
      await repo.update(e.id, {
        // the channel brought the longer stay: that is the yes
        state: covered && !cancelled ? "confirmed" : "lapsed",
        decidedAt: deps.clock.now().toString(),
      });
      n++;
      continue;
    }
    const day =
      e.kind === "early_check_in"
        ? e.arrivalDate
        : e.kind === "late_check_out"
          ? e.departureDate
          : null;
    if (!cancelled && (day === null || e.day === day)) continue;
    const agreed = e.state === "confirmed";
    if (agreed) await undo(deps, tx, orgId, e, "lapsed", null, false);
    else await repo.update(e.id, { state: "lapsed", decidedAt: deps.clock.now().toString() });
    if (agreed && !cancelled) await tellTeam(deps, tx, orgId, e, "extra_lapsed");
    n++;
  }
  return n;
}

// ---- what an agreement changes -----------------------------------------------------------

async function confirm(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  row: OfferStayRow,
  userId: string | null,
): Promise<void> {
  const repo = repoOf(deps, tx, orgId);
  const nowIso = deps.clock.now().toString();
  const done = { state: "confirmed" as const, decidedAt: nowIso, decidedBy: userId };
  const date = o.day ?? momentIn(deps.clock, row.timezone).today;
  if (o.kind === "extra_night") {
    // a channel's booking is changed on the channel, and comes back from there
    if (row.stay.channel === null) {
      await addNights(deps, tx, orgId, o, userId);
      // the nights are part of the booking's total; its taxes are lines of their own
      await bill(tx, orgId, o, { date, sign: 1, userId });
    }
    await repo.update(o.id, done);
    return;
  }
  const folioLineId = await bill(tx, orgId, o, { date, sign: 1, userId });
  let blockId: string | null = null;
  const night = closedNight(o);
  if (o.closesNight && night && row.roomTypeId) {
    blockId = Id.next();
    await new DrizzleOperationsRepository(tx, orgId).insertBlock({
      id: blockId,
      propertyId: o.propertyId,
      roomTypeId: row.roomTypeId,
      unitId: row.unitId,
      dateFrom: night,
      dateTo: LocalDate.parse(night).plusDays(1).toString(),
      reason: "guest_extra",
      reducesAvailability: true,
      ...(userId ? { createdBy: userId } : {}),
    });
    await recomputeAvailability(
      tx,
      orgId,
      o.propertyId,
      row.roomTypeId,
      night,
      night,
      Date.parse(nowIso),
      "guest_extra",
    );
  }
  await repo.update(o.id, { ...done, folioLineId, blockId });
  if (o.kind !== "extra") await hoursChanged(deps, tx, orgId, o, "agreed");
}

/**
 * On the guest's bill, or off it again: a line on a bill is never rubbed out. Returns the line
 * of the thing itself, `null` when it costs nothing.
 */
async function bill(
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  how: { date: string; sign: 1 | -1; userId: string | null },
): Promise<string | null> {
  if (o.amountMinor <= 0) return null;
  const billing = new DrizzleBillingRepository(tx, orgId);
  const folioId = await billing.ensureFolio(o.bookingId);
  const off = how.sign < 0 ? ": cancelled" : "";
  const add = (kind: "extra" | "tax" | "tourist_tax", description: string, minor: number) =>
    billing.addLine(
      folioId,
      { kind, description: `${description}${off}`, date: how.date, amountMinor: how.sign * minor },
      how.userId ?? undefined,
    );
  const net = o.amountMinor - o.vatMinor - o.cityTaxMinor;
  const line = o.kind === "extra_night" ? null : await add("extra", lineText(o), net);
  if (o.vatMinor > 0) await add("tax", "VAT", o.vatMinor);
  if (o.cityTaxMinor > 0) await add("tourist_tax", "City tax", o.cityTaxMinor);
  return line;
}

/** The night that could bring somebody in the way: before an early arrival, after a late departure. */
function closedNight(o: StayExtraRow): string | null {
  if (!o.day) return null;
  return o.kind === "early_check_in"
    ? LocalDate.parse(o.day).minusDays(1).toString()
    : o.kind === "late_check_out"
      ? o.day
      : null;
}

async function hoursChanged(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  how: string,
): Promise<void> {
  await followStay(deps, tx, orgId, o.bookingId);
  await enqueueOutbox(tx, {
    type: "booking.extra_agreed",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: o.bookingId as Id },
    payload: { propertyId: o.propertyId, bookingId: o.bookingId },
    occurredAt: deps.clock.now().toString(),
    dedupeKey: `booking.extra_agreed:${o.id}:${how}`,
  });
}

async function undo(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  state: "cancelled" | "lapsed",
  userId?: string | null,
  replan = true,
): Promise<void> {
  const nowIso = deps.clock.now().toString();
  if (o.folioLineId)
    await bill(tx, orgId, o, {
      date: o.day ?? (await listingToday(tx, o.propertyId, deps.clock)).toString(),
      sign: -1,
      userId: userId ?? null,
    });
  if (o.blockId) {
    const b = await new DrizzleOperationsRepository(tx, orgId).cancelBlock(o.blockId);
    if (b)
      await recomputeAvailability(
        tx,
        orgId,
        b.propertyId,
        b.roomTypeId,
        b.dateFrom,
        LocalDate.parse(b.dateTo).minusDays(1).toString(),
        Date.parse(nowIso),
        "guest_extra",
      );
  }
  await repoOf(deps, tx, orgId).update(o.id, {
    state,
    decidedAt: nowIso,
    decidedBy: userId ?? null,
  });
  if (o.kind !== "extra" && replan) await hoursChanged(deps, tx, orgId, o, state);
}

/** A direct booking grows by the nights, at the price the guest saw. */
async function addNights(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  userId: string | null,
): Promise<void> {
  const [last] = await rawRows<{ normalised: BookingRevisionPayload; n: number }>(
    tx,
    sql`select normalised, (select count(*)::int from booking_revision where booking_id = ${o.bookingId}) as n
        from booking_revision where booking_id = ${o.bookingId} order by inserted_at desc limit 1`,
  );
  const room = last?.normalised.rooms[0];
  const added = Object.entries(o.nightly ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!last || !room || added.length === 0)
    throw new StayExtraError("not_offered", "The booking cannot be extended");
  // the team may have agreed on another sum: spread it over the nights, the rest on the last
  const net = o.amountMinor - o.vatMinor - o.cityTaxMinor;
  const seen = added.reduce((a, [, m]) => a + m, 0);
  let left = net;
  const nightly = Object.fromEntries(
    added.map(([d, m], i) => {
      const share = i === added.length - 1 ? left : Math.floor((net * m) / Math.max(1, seen));
      left -= share;
      return [d, share];
    }),
  );
  await applyDirectRevision(
    deps,
    tx,
    orgId,
    directBookingChange(
      { ...last.normalised, raw: {} },
      {
        status: "modified",
        arrivalDate: o.side === "before" ? added[0]![0] : o.arrivalDate,
        departureDate:
          o.side === "before"
            ? o.departureDate
            : LocalDate.parse(added.at(-1)![0]).plusDays(1).toString(),
        nightly: { ...room.days, ...nightly },
        nowIso: deps.clock.now().toString(),
        sequence: last.n + 1,
      },
    ),
    "extra_night",
    userId,
  );
}

/** On the bill, which is one document for the guest, the owner and the accountant. */
function lineText(o: StayExtraRow): string {
  if (o.kind === "early_check_in") return `Early check-in, ${o.time ?? ""}`;
  if (o.kind === "late_check_out") return `Late check-out, ${o.time ?? ""}`;
  return o.quantity > 1 ? `${o.name ?? "Extra"} × ${String(o.quantity)}` : (o.name ?? "Extra");
}

// ---- telling people ---------------------------------------------------------------------

async function tellGuest(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  what: "confirmed" | "declined" | "cancelled",
  userId?: string | null,
): Promise<void> {
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const threadId = await messaging.threadOf(o.bookingId);
  if (!threadId) return;
  const [g] = await rawRows<{ language: string | null; arrival: string; departure: string }>(
    tx,
    sql`select coalesce(t.guest_language, g.language) as language, b.arrival_date::text as arrival, b.departure_date::text as departure
        from booking b left join guest g on g.id = b.guest_id left join message_thread t on t.id = ${threadId}
        where b.id = ${o.bookingId}`,
  );
  const language = guestLanguageOf(g?.language);
  const say = stayExtraPhrases(language);
  const channel = o.channel === null ? null : channelTitle(o.channel);
  const name = o.kind === "extra" ? (o.name ?? "") : say.what[o.kind];
  const lines: string[] = [];
  if (what !== "confirmed")
    lines.push(what === "declined" ? say.declined(name) : say.cancelled(name));
  else {
    if (o.kind === "early_check_in") lines.push(say.early(o.time ?? "", o.day ?? ""));
    else if (o.kind === "late_check_out") lines.push(say.late(o.time ?? "", o.day ?? ""));
    else if (o.kind === "extra") lines.push(say.extra(name));
    else if (channel) lines.push(say.nightsOnChannel(channel));
    else lines.push(say.nights(g?.arrival ?? "", g?.departure ?? ""));
    if (o.amountMinor > 0 && !(o.kind === "extra_night" && channel)) {
      const amount = guestMoney(language, o.amountMinor, o.currency);
      lines.push(
        channel && channelKey(o.channel) === "airbnb"
          ? say.askedOnChannel(amount, channel)
          : say.onTheBill(amount),
      );
    }
  }
  const first = o.guestName.split(/\s+/)[0] ?? "";
  const body = `${autopilotPhrases(language).greeting(first)}\n\n${lines.join(" ")}`;
  const id = await messaging.queueGuestMessage(threadId, {
    authorType: userId ? "staff" : "automation",
    authorId: userId ?? null,
    body,
    sentAt: deps.clock.now().toString(),
    // it says what became of an order; a question in the same conversation still waits
    holding: o.source === "guest",
  });
  await enqueueOutbox(tx, {
    type: "message.deliver",
    orgId: orgId as Id,
    aggregate: { kind: "message", id: id as Id },
    payload: { messageId: id },
    occurredAt: deps.clock.now().toString(),
    dedupeKey: `message.deliver:${id}`,
  });
}

/** "13:00 on Wednesday, 10 March, €28": the numbers, for a mail that is read in passing. */
function detailOf(o: StayExtraRow, language: "en" | "fr" | "ar"): string {
  const amount = o.amountMinor > 0 ? guestMoney(language, o.amountMinor, o.currency) : null;
  const nights = Object.keys(o.nightly ?? {}).sort(byCharacter);
  const when =
    o.kind === "extra_night"
      ? nights.map((d) => guestDay(language, d)).join(", ")
      : o.time && o.day
        ? `${guestTime(language, o.time)}, ${guestDay(language, o.day)}`
        : o.quantity > 1
          ? `× ${String(o.quantity)}`
          : null;
  return [when, amount].filter(Boolean).join(" · ") || (o.name ?? "");
}

async function tellTeam(
  deps: StayExtraDeps,
  tx: Tx,
  orgId: string,
  o: StayExtraRow,
  kind: "extra_requested" | "extra_agreed" | "extra_lapsed",
): Promise<void> {
  // no name in it: an event is kept as it is, and a guest's name is sealed everywhere else
  const what = o.kind === "extra" ? (o.name ?? "") : o.kind;
  await notifyTeam(tx, orgId, deps.clock.now().toString(), {
    kind,
    to: null,
    propertyId: o.propertyId,
    params: {
      what,
      detail: detailOf(o, "en"),
      detail_fr: detailOf(o, "fr"),
      detail_ar: detailOf(o, "ar"),
    },
    path: kind === "extra_requested" ? "/reservations/extras" : `/reservations/${o.bookingId}`,
    text: `${kind.replace("_", " ")} (${what}): ${detailOf(o, "en")}`,
    ref: { bookingId: o.bookingId, extraId: o.id },
    dedupeKey: `${o.id}:${kind}`,
  });
}
