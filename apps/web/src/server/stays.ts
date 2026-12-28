import { getTranslations } from "next-intl/server";
import {
  agreeStayChange,
  autoAssign,
  checkRoomMoves,
  checkSellable,
  directBookingChange,
  LocalDate,
  openDirect,
  priceStayChange,
  soldHere,
  stayFixed,
  type BookingRevisionPayload,
  type StayChangePrice,
  type StayDiscount,
  type StayFixed,
  byText,
} from "@pms/core";
import {
  DrizzleAriStore,
  DrizzlePropertyRepository,
  DrizzleRoomsRepository,
  rawRows,
  sql,
  type PropertyRoomPlan,
} from "@pms/db";
import {
  askConfirmation,
  freeForGuest,
  rememberDiscount,
  stayChangeBasis,
  type StayChangeBasis,
} from "@pms/jobs";
import { groupSellReasons } from "@/app/(console)/reservations/sell-reasons";
import { exactMoney, nightRuns } from "@/lib/format";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { applyDirect } from "./reservations";
import { moveRooms } from "./rooms";

/** The sellability check's reasons in the host's language, one sentence per kind. */
export async function sellReasonWords(
  ctx: ActorCtx,
  reasons: readonly string[],
): Promise<string[]> {
  if (reasons.length === 0) return [];
  const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.sellReasons" });
  return groupSellReasons(reasons).map((r) =>
    r.kind === "other"
      ? r.raw
      : t(r.kind, {
          dates: nightRuns([...r.dates].sort(byText), ctx.locale),
          n: r.n ?? 0,
          room: r.room ?? "",
        }),
  );
}

export interface StayChange {
  propertyId: string;
  bookingRoomId: string;
  /** New first night and check-out day (half-open, rule 5). */
  from: string;
  to: string;
  /** The room asked for; left out, the stay keeps its room or gets the best free one. */
  unitId?: string | undefined;
}

interface Side {
  from: string;
  to: string;
  nights: number;
}
export type StayQuote =
  | {
      ok: false;
      /**
       * `full`: no room of this type is free on every night. `room`: the room asked for is not.
       * `least`: the total agreed does not cover the fees and taxes.
       */
      why: StayFixed | "full" | "room" | "least";
      /** The channel that sold the stay, when the dates are changed there. */
      channel: string | null;
      words: string[];
    }
  | {
      ok: true;
      currency: string;
      guest: string;
      before: Side;
      after: Side;
      /** The new price, all in, next to the one agreed. */
      price: StayChangePrice;
      /**
       * What another total and the payments are worked out from, so the form can show both while
       * the host is on the phone (`agreeStayChange`, `followPlan`).
       */
      basis: StayChangeBasis;
      /** Rules of the rate plan the new dates break: the host may go ahead, and knows. */
      warnings: string[];
      /** What happens to the room, for a room type with several. */
      room: { before: string | null; after: string | null; unitId: string | null } | null;
    };

interface StayRow {
  bookingId: string;
  status: string;
  otaName: string | null;
  currency: string;
  from: string;
  to: string;
  state: "expected" | "checked_in" | "checked_out" | "no_show";
  roomTypeId: string | null;
  ratePlanId: string | null;
  rooms: number;
  guest: string;
  nightly: Record<string, number> | null;
}

async function loadStay(
  ctx: ActorCtx,
  propertyId: string,
  bookingRoomId: string,
): Promise<StayRow> {
  const [row] = await rawRows<StayRow>(
    ctx.tx,
    sql`select b.id as "bookingId", b.status, b.ota_name as "otaName", b.currency, br.checkin_date::text as "from", br.checkout_date::text as "to",
        coalesce(ss.state, 'expected') as state, br.room_type_id as "roomTypeId", br.rate_plan_id as "ratePlanId",
        (select count(*)::int from booking_room o where o.booking_id = b.id) as rooms,
        trim(coalesce(br.guest_names->0->>'name', '') || ' ' || coalesce(br.guest_names->0->>'surname', '')) as guest,
        (select jsonb_object_agg(d.date::text, d.amount_minor) from booking_room_day d where d.booking_room_id = br.id) as nightly
      from booking_room br join booking b on b.id = br.booking_id left join stay_state ss on ss.booking_room_id = br.id
      where br.id = ${bookingRoomId} and b.property_id = ${propertyId}`,
  );
  if (!row) throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  return row;
}

const nightsBetween = (from: string, to: string): number =>
  LocalDate.parse(from).daysUntil(LocalDate.parse(to));

/** The room a stay sleeps in on its new dates: the one asked for, its own, or the best free one. */
function chooseRoom(
  plan: PropertyRoomPlan,
  change: StayChange,
  roomTypeId: string,
): { ok: true; unitId: string | null; was: string | null } | { ok: false } {
  const stay = plan.stays.find((s) => s.bookingRoomId === change.bookingRoomId);
  const was = stay?.unitId ?? null;
  const moved = {
    ...plan,
    stays: plan.stays
      .filter((s) => s.bookingRoomId !== change.bookingRoomId)
      .concat(
        stay ? [{ ...stay, from: change.from, to: change.to, unitId: null, locked: false }] : [],
      ),
  };
  const free = (unitId: string): boolean =>
    checkRoomMoves([{ bookingRoomId: change.bookingRoomId, unitId }], moved).length === 0;
  if (change.unitId !== undefined && change.unitId !== was) {
    if (stay?.locked || !free(change.unitId)) return { ok: false };
    return { ok: true, unitId: change.unitId, was };
  }
  if (was !== null && free(was)) return { ok: true, unitId: was, was };
  const [pick] = autoAssign(
    [
      {
        bookingId: change.bookingRoomId,
        bookingRoomId: change.bookingRoomId,
        roomTypeId,
        checkinDate: change.from,
        checkoutDate: change.to,
      },
    ],
    plan.units.filter((u) => free(u.id)).map((u) => ({ ...u, busy: [] })),
  );
  return { ok: true, unitId: was === null ? null : (pick?.unitId ?? null), was };
}

type Refusal = Extract<StayQuote, { ok: false }>;
type Offer = Extract<StayQuote, { ok: true }>;
type Planned =
  | { ok: false; quote: Refusal }
  | {
      ok: true;
      quote: Offer;
      bookingId: string;
      /** The room before the change, for the undo. */
      wasUnitId: string | null;
    };

/** Everything the host should know before the dates change, and what the change will write. */
async function planChange(ctx: ActorCtx, change: StayChange): Promise<Planned> {
  const stay = await loadStay(ctx, change.propertyId, change.bookingRoomId);
  const refuse = (why: Refusal["why"], words: string[] = []): Planned => ({
    ok: false,
    quote: { ok: false, why, channel: why === "channel" ? stay.otaName : null, words },
  });
  const fixed = stayFixed({
    direct: soldHere(stay.otaName),
    status: stay.status,
    state: stay.state,
    rooms: stay.rooms,
    mapped: stay.roomTypeId !== null && stay.ratePlanId !== null,
    from: stay.from,
    newFrom: change.from,
  });
  if (fixed) return refuse(fixed);
  const roomTypeId = stay.roomTypeId!;
  const held = Object.fromEntries(
    Object.entries(stay.nightly ?? {}).map(([date, minor]) => [date, Number(minor)]),
  );
  const cells = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).rateCells(
    stay.ratePlanId!,
    change.from,
    change.to,
  );
  const left = await new DrizzleAriStore(ctx.tx).roomsLeft(
    change.propertyId,
    change.from,
    change.to,
  );
  // the nights kept free around other stays, with this one out of the way
  const around = await freeForGuest(
    ctx.tx,
    ctx.orgId,
    {
      propertyId: change.propertyId,
      roomTypeId,
      from: change.from,
      to: change.to,
      nowMs: (await container()).clock.now().epochMilliseconds,
    },
    new Set([change.bookingRoomId]),
  );
  const check = checkSellable({
    arrivalDate: change.from,
    departureDate: change.to,
    rateCells: cells,
    // the stay's own nights are free for it
    availability: new Map(
      left
        .filter((n) => n.roomTypeId === roomTypeId)
        .map((n) => [n.date, n.available + (n.date in held ? 1 : 0)]),
    ),
    kept: new Map(around.flatMap((n) => (n.why && openDirect(n) < 1 ? [[n.date, n.why]] : []))),
  });
  const full = check.reasons.filter((r) => r.startsWith("no availability"));
  if (full.length > 0) return refuse("full", await sellReasonWords(ctx, full));
  const basis = await stayChangeBasis(await container(), ctx.tx, ctx.orgId, {
    bookingId: stay.bookingId,
    nightly: held,
    rates: new Map(
      cells.flatMap((c) => (c.values.rate === undefined ? [] : [[c.date, c.values.rate] as const])),
    ),
    from: change.from,
    to: change.to,
  });
  const rooms = await new DrizzleRoomsRepository(ctx.tx).plan(
    change.propertyId,
    change.from < stay.from ? change.from : stay.from,
    change.to > stay.to ? change.to : stay.to,
  );
  const several = rooms.units.filter((u) => u.roomTypeId === roomTypeId).length > 1;
  const room = several ? chooseRoom(rooms, change, roomTypeId) : null;
  if (room && !room.ok) return refuse("room");
  const nameOf = (id: string | null): string | null =>
    rooms.units.find((u) => u.id === id)?.name ?? null;
  return {
    ok: true,
    bookingId: stay.bookingId,
    wasUnitId: room?.was ?? null,
    quote: {
      ok: true,
      currency: stay.currency,
      guest: stay.guest,
      before: {
        from: stay.from,
        to: stay.to,
        nights: nightsBetween(stay.from, stay.to),
      },
      after: {
        from: change.from,
        to: change.to,
        nights: nightsBetween(change.from, change.to),
      },
      price: priceStayChange(basis.price),
      basis,
      warnings: await sellReasonWords(
        ctx,
        check.reasons.filter((r) => !r.startsWith("no rate")),
      ),
      room: room
        ? { before: nameOf(room.was), after: nameOf(room.unitId), unitId: room.unitId }
        : null,
    },
  };
}

/** What new dates would cost and break, without changing anything (CAL-12, spec 08 §8.4). */
export async function quoteStayChange(ctx: ActorCtx, change: StayChange): Promise<StayQuote> {
  return (await planChange(ctx, change)).quote;
}

/** Takes a change of dates back. */
export interface StayUndo {
  propertyId: string;
  bookingId: string;
  bookingRoomId: string;
  /** The revision the change wrote: the undo is refused when the booking has changed again since. */
  revisionId: string;
  unitId: string | null;
  /** What was off the nights before, for the bill. */
  discount: StayDiscount | null;
  /** The guest was mailed the new dates, so they are mailed the old ones when they come back. */
  told: boolean;
}
export type StayChanged =
  | { ok: true; undo: StayUndo; totalMinor: number; currency: string; waiting: boolean }
  | { ok: false; quote: Refusal };

interface StoredRevision {
  id: string;
  normalised: BookingRevisionPayload;
  n: number;
}
const lastRevisions = (ctx: ActorCtx, bookingId: string): Promise<StoredRevision[]> =>
  rawRows<StoredRevision>(
    ctx.tx,
    sql`select channex_revision_id as id, normalised, (select count(*)::int from booking_revision where booking_id = ${bookingId}) as n
      from booking_revision where booking_id = ${bookingId} order by inserted_at desc, system_id desc limit 2`,
  );

async function writeDates(
  ctx: ActorCtx,
  last: StoredRevision,
  to: { from: string; to: string; nightly: Record<string, number> },
): Promise<string> {
  const c = await container();
  const rev = directBookingChange(
    { ...last.normalised, raw: {} },
    {
      status: "modified",
      arrivalDate: to.from,
      departureDate: to.to,
      nightly: to.nightly,
      nowIso: c.clock.now().toString(),
      sequence: last.n + 1,
    },
  );
  await applyDirect(ctx, rev);
  return rev.revisionId;
}

/** Put the stay in a room after its dates moved; false when it is left waiting for one. */
async function settle(
  ctx: ActorCtx,
  propertyId: string,
  bookingRoomId: string,
  unitId: string | null,
): Promise<boolean> {
  const [now] = await rawRows<{ unitId: string | null }>(
    ctx.tx,
    sql`select assigned_unit_id as "unitId" from booking_room where id = ${bookingRoomId}`,
  );
  if (now?.unitId === unitId || unitId === null) return now?.unitId != null;
  return (await moveRooms(ctx, propertyId, [{ bookingRoomId, unitId }])).ok;
}

/**
 * Change the dates of a stay sold here, on the path every booking takes (spec 08 §8.4, §8.11):
 * a new revision, and availability, turnovers, door codes, the bill, the payments and the
 * channels follow. `totalMinor` is everything the guest pays, as agreed with them; null takes the
 * quoted price. `tell` mails them the new confirmation.
 */
export async function changeStay(
  ctx: ActorCtx,
  change: StayChange,
  totalMinor: number | null,
  tell = false,
): Promise<StayChanged> {
  await new DrizzleRoomsRepository(ctx.tx).lockProperty(change.propertyId);
  const p = await planChange(ctx, change);
  if (!p.ok) return { ok: false, quote: p.quote };
  const { basis, currency } = p.quote;
  const price = totalMinor === null ? p.quote.price : agreeStayChange(basis.price, totalMinor);
  if (!price)
    return {
      ok: false,
      quote: {
        ok: false,
        why: "least",
        channel: null,
        words: [exactMoney(p.quote.price.leastMinor, currency, ctx.locale)],
      },
    };
  const [last] = await lastRevisions(ctx, p.bookingId);
  const revisionId = await writeDates(ctx, last!, {
    from: change.from,
    to: change.to,
    nightly: price.nightly,
  });
  const discount = await rememberDiscount(ctx.tx, ctx.orgId, p.bookingId, price.discount);
  const told = tell && basis.canTell;
  if (told)
    await askConfirmation(await container(), ctx.tx, ctx.orgId, p.bookingId, { changed: true });
  const settled = p.quote.room
    ? await settle(ctx, change.propertyId, change.bookingRoomId, p.quote.room.unitId)
    : true;
  return {
    ok: true,
    undo: {
      propertyId: change.propertyId,
      bookingId: p.bookingId,
      bookingRoomId: change.bookingRoomId,
      revisionId,
      unitId: p.wasUnitId,
      discount,
      told,
    },
    totalMinor: price.after.totalMinor,
    currency,
    waiting: !settled && p.wasUnitId !== null,
  };
}

/** Back to the dates, the price and the room from before, unless something changed in between. */
export async function undoStayChange(ctx: ActorCtx, undo: StayUndo): Promise<{ ok: boolean }> {
  await new DrizzleRoomsRepository(ctx.tx).lockProperty(undo.propertyId);
  const stay = await loadStay(ctx, undo.propertyId, undo.bookingRoomId);
  const [last, before] = await lastRevisions(ctx, stay.bookingId);
  if (!last || last.id !== undo.revisionId || !before) return { ok: false };
  const room = before.normalised.rooms[0]!;
  const left = await new DrizzleAriStore(ctx.tx).roomsLeft(
    undo.propertyId,
    room.checkinDate,
    room.checkoutDate,
  );
  // the nights it gave up may have been sold in the meantime
  const gone = Object.keys(room.days).some(
    (d) =>
      !(d in (stay.nightly ?? {})) &&
      (left.find((n) => n.roomTypeId === stay.roomTypeId && n.date === d)?.available ?? 0) < 1,
  );
  if (gone) return { ok: false };
  await writeDates(ctx, last, {
    from: room.checkinDate,
    to: room.checkoutDate,
    nightly: room.days,
  });
  await rememberDiscount(ctx.tx, ctx.orgId, stay.bookingId, undo.discount);
  await settle(ctx, undo.propertyId, undo.bookingRoomId, undo.unitId);
  if (undo.told)
    await askConfirmation(await container(), ctx.tx, ctx.orgId, stay.bookingId, { changed: true });
  return { ok: true };
}
