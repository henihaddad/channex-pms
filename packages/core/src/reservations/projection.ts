import type { BookingRevisionPayload } from "../connectivity/port.js";
import { channelKey } from "../pricing/defaults.js";
import type { BookingProjection, MappingState, RevisionDiff } from "./types.js";

/** Revisions apply in (inserted_at, system_id) order (BK-5). Returns true if `rev` is newer than the projection. */
export function isNewerThan(
  rev: BookingRevisionPayload,
  projection: BookingProjection | null,
): boolean {
  if (!projection) return true;
  if (rev.insertedAt !== projection.lastInsertedAt)
    return rev.insertedAt > projection.lastInsertedAt;
  return rev.systemId > projection.lastSystemId;
}

export function mappingStateOf(rev: {
  rooms: ReadonlyArray<{ roomTypeId: string | null; ratePlanId: string | null }>;
}): MappingState {
  if (rev.rooms.some((r) => r.roomTypeId === null)) return "unmapped_room";
  if (rev.rooms.some((r) => r.ratePlanId === null)) return "unmapped_rate";
  return "mapped";
}

/**
 * Who has the guest's money. Channex leaves `payment_collect` empty on Airbnb bookings (Bookings
 * Collection, "Airbnb examples"), and an empty one "usually" means that the property collects it. But
 * Airbnb takes every payment itself and pays the host out: its guests owe us nothing for the nights.
 */
export function collectedBy(
  rev: Pick<BookingRevisionPayload, "paymentCollect" | "otaName">,
): "property" | "ota" | null {
  return rev.paymentCollect ?? (channelKey(rev.otaName) === "airbnb" ? "ota" : null);
}

/**
 * What a revision makes of a booking. What people decided about the stay outlives it (BK-9): a room
 * mapped by hand stays mapped, a room moved to another unit type or listing stays there, and its
 * `id` carries the assigned unit and the check-in. That holds for as long as the channel books the
 * same thing; when the channel itself changes the room, the channel wins.
 */
export function projectRevision(
  rev: BookingRevisionPayload,
  bookingId: string,
  prev: BookingProjection | null = null,
): BookingProjection {
  const { rooms, moved } = carryRooms(prev, rev.rooms);
  return {
    bookingId,
    channexBookingId: rev.bookingId,
    propertyId: prev && moved ? prev.propertyId : rev.propertyId,
    status: rev.status,
    arrivalDate: rev.arrivalDate,
    departureDate: rev.departureDate,
    currency: rev.currency,
    totalAmountMinor: rev.amount,
    otaCommissionMinor: rev.otaCommission ?? null,
    paymentCollect: collectedBy(rev),
    paymentType: rev.paymentType ?? null,
    otaName: rev.otaName,
    otaReservationCode: rev.otaReservationCode,
    mappingState: mappingStateOf({ rooms }),
    rooms,
    customer: rev.customer,
    ...toldSoFar(rev, prev),
    lastInsertedAt: rev.insertedAt,
    lastSystemId: rev.systemId,
    lastRevisionId: rev.revisionId,
    ...(prev?.version === undefined ? {} : { version: prev.version }),
  };
}

/**
 * When the guest is expected and what they asked for (BK-12). A revision that does not say it again
 * takes nothing away, and one that only repeats its old time does not undo what the guest or somebody
 * here has said since.
 */
function toldSoFar(
  { arrivalHour, wishes }: BookingRevisionPayload,
  prev: BookingProjection | null,
): Pick<BookingProjection, "arrivalHour" | "channelArrivalHour" | "wishes"> {
  const isNews = arrivalHour !== undefined && arrivalHour !== prev?.channelArrivalHour;
  const expected = isNews ? arrivalHour : prev?.arrivalHour;
  const fromChannel = arrivalHour ?? prev?.channelArrivalHour;
  const asked = wishes ?? prev?.wishes;
  return {
    ...(expected ? { arrivalHour: expected } : {}),
    ...(fromChannel ? { channelArrivalHour: fromChannel } : {}),
    ...(asked ? { wishes: asked } : {}),
  };
}

type Room = BookingProjection["rooms"][number];

/** What the channel said when it booked this room. */
const booked = (r: Room): string | null =>
  r.channelRoomTypeId === undefined ? r.roomTypeId : r.channelRoomTypeId;

function carryRooms(
  prev: BookingProjection | null,
  incoming: BookingRevisionPayload["rooms"],
): { rooms: Room[]; moved: boolean } {
  const left = [...(prev?.rooms ?? [])];
  const found = new Map<number, Room>();
  const pair = (same: (old: Room, r: BookingRevisionPayload["rooms"][number]) => boolean): void =>
    incoming.forEach((r, i) => {
      if (found.has(i)) return;
      const at = left.findIndex((old) => same(old, r));
      if (at >= 0) found.set(i, left.splice(at, 1)[0]!);
    });
  // the same room on the same dates, then on dates near them, then on others, then what is left
  pair(
    (old, r) =>
      booked(old) === r.roomTypeId &&
      old.checkinDate === r.checkinDate &&
      old.checkoutDate === r.checkoutDate,
  );
  pair(
    (old, r) =>
      booked(old) === r.roomTypeId &&
      old.checkinDate < r.checkoutDate &&
      r.checkinDate < old.checkoutDate,
  );
  pair((old, r) => booked(old) === r.roomTypeId);
  pair(() => true);
  let moved = false;
  const rooms = incoming.map((r, i): Room => {
    const old = found.get(i);
    const stays = old !== undefined && booked(old) === r.roomTypeId && old.roomTypeId !== null;
    const elsewhere = stays && old.roomTypeId !== r.roomTypeId;
    if (elsewhere) moved = true;
    return {
      ...(old?.id ? { id: old.id } : {}),
      roomTypeId: stays ? old.roomTypeId : r.roomTypeId,
      channelRoomTypeId: r.roomTypeId,
      ratePlanId: elsewhere ? old.ratePlanId : (r.ratePlanId ?? (stays ? old.ratePlanId : null)),
      checkinDate: r.checkinDate,
      checkoutDate: r.checkoutDate,
      days: r.days,
      occupancy: r.occupancy,
      guests: r.guests,
    };
  });
  return { rooms, moved };
}

/** Booked room-nights of a projection: cancelled bookings hold none. */
export function bookedNights(
  p: BookingProjection | null,
): Array<{ roomTypeId: string | null; date: string }> {
  if (!p || p.status === "cancelled") return [];
  const out: Array<{ roomTypeId: string | null; date: string }> = [];
  for (const r of p.rooms)
    for (const date of Object.keys(r.days)) out.push({ roomTypeId: r.roomTypeId, date });
  return out;
}

export function diffProjection(
  prev: BookingProjection | null,
  next: BookingProjection,
): RevisionDiff {
  const before = bookedNights(prev);
  const after = bookedNights(next);
  return {
    first: prev === null,
    statusChanged:
      prev?.status === next.status ? null : { from: prev?.status ?? null, to: next.status },
    datesChanged:
      prev && prev.arrivalDate === next.arrivalDate && prev.departureDate === next.departureDate
        ? null
        : {
            from: prev ? { arrival: prev.arrivalDate, departure: prev.departureDate } : null,
            to: { arrival: next.arrivalDate, departure: next.departureDate },
          },
    amountChanged: prev?.totalAmountMinor !== next.totalAmountMinor,
    ...(prev && next.arrivalHour && next.arrivalHour !== prev.arrivalHour
      ? { arrivalHourChanged: { from: prev.arrivalHour ?? null, to: next.arrivalHour } }
      : {}),
    ...(prev && next.wishes && next.wishes.join("\n") !== prev.wishes?.join("\n")
      ? { wishesChanged: true as const }
      : {}),
    nightsAdded: beyond(after, before),
    nightsRemoved: beyond(before, after),
    mappingState: next.mappingState,
  };
}

/**
 * The nights in `these` that `those` do not have. Two rooms of one type on one night are two: a
 * booking that goes from two rooms to one gives a room back.
 */
function beyond<N extends { roomTypeId: string | null; date: string }>(
  these: readonly N[],
  those: readonly N[],
): N[] {
  const key = (n: N): string => `${n.roomTypeId ?? "?"}|${n.date}`;
  const left = new Map<string, number>();
  for (const n of those) left.set(key(n), (left.get(key(n)) ?? 0) + 1);
  return these.filter((n) => {
    const had = left.get(key(n)) ?? 0;
    left.set(key(n), had - 1);
    return had <= 0;
  });
}
