import type { BookingRevisionPayload } from "../connectivity/port.js";

type Room = BookingRevisionPayload["rooms"][number];

/**
 * A revision as the history keeps it (PRIV-1): the stay, its dates and its money, and nobody's
 * name. The history never changes, so whatever it says about a person could never be forgotten.
 */
export type StoredRevision = Omit<
  BookingRevisionPayload,
  "customer" | "guarantee" | "raw" | "rooms"
> & { rooms: Array<Omit<Room, "guests">> };

/**
 * What of a revision is kept in the open. The guest stands, sealed, on `guest`; the card on
 * `payment_instrument`, which is emptied a month after the stay (PCI-4).
 */
export function withoutGuest(rev: StoredRevision | BookingRevisionPayload): StoredRevision {
  const { customer, guarantee, raw, rooms, ...stay } = rev as BookingRevisionPayload;
  return { ...stay, rooms: rooms.map(({ guests, ...room }) => room) };
}

/** The same revision with its guest, for whatever continues it: a change or a cancellation made here. */
export function withGuest(
  stored: StoredRevision,
  customer: BookingRevisionPayload["customer"],
  guests: ReadonlyArray<Room["guests"]>,
): BookingRevisionPayload {
  const stay = withoutGuest(stored);
  return {
    ...stay,
    customer,
    rooms: stay.rooms.map((room, i) => ({ ...room, guests: guests[i] ?? [] })),
    raw: null,
  };
}

const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * The channel's message as it is sealed and kept for a dispute: all of it but the card, which has to
 * be forgotten sooner. A booking made here came with no message.
 */
export function withoutCard(raw: unknown): unknown {
  const message = object(raw);
  const { guarantee, ...attributes } = object(message.attributes);
  return "attributes" in message ? { ...message, attributes } : null;
}

/**
 * A row from before the history was kept without names, made like one written today. The channel's
 * own codes of its rooms and rates were only in its message then; they say what an unmapped
 * booking is about, so they stay readable.
 */
export function asKeptToday(
  normalised: StoredRevision | BookingRevisionPayload,
  raw: unknown,
): { normalised: StoredRevision; message: unknown } {
  const kept = withoutGuest(normalised);
  const rooms = object(object(raw).attributes).rooms;
  const codes = Array.isArray(rooms) ? rooms.map((r) => channelCodes(object(r).meta)) : [];
  return {
    normalised: {
      ...kept,
      rooms: kept.rooms.map((room, i) => {
        const meta = { ...codes[i], ...room.meta };
        return Object.keys(meta).length > 0 ? { ...room, meta } : room;
      }),
    },
    message: withoutCard(raw),
  };
}

/** What the channel calls the room and the rate it sold (docs: Bookings Collection › Booking Room). */
export function channelCodes(meta: unknown): { roomTypeCode?: string; ratePlanCode?: string } {
  const { room_type_code: room, rate_plan_code: rate } = object(meta);
  const said = (v: unknown): v is string | number =>
    typeof v === "number" || (typeof v === "string" && v !== "");
  return {
    ...(said(room) ? { roomTypeCode: String(room) } : {}),
    ...(said(rate) ? { ratePlanCode: String(rate) } : {}),
  };
}
