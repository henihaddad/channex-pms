import type { BookingRevisionPayload } from "../connectivity/port.js";
import { maskCardNumbers } from "../shared/card-number.js";
import { roomTerms, toldWhenBooking, whereFrom, whoBooked, type GuestTold } from "./told.js";

type Room = BookingRevisionPayload["rooms"][number];

/**
 * A revision as the history keeps it (PRIV-1): the stay, its dates and its money, and nobody's
 * name. The history never changes, so whatever it says about a person could never be forgotten.
 */
export type StoredRevision = Omit<
  BookingRevisionPayload,
  "customer" | "wishes" | "guarantee" | "raw" | "rooms"
> & { rooms: Array<Omit<Room, "guests">> };

/**
 * What of a revision is kept in the open. The guest stands, sealed, on `guest`; what they asked for
 * and where they live on `booking`, sealed too; the card on `payment_instrument`, which is emptied a
 * month after the stay (PCI-4).
 */
export function withoutGuest(rev: StoredRevision | BookingRevisionPayload): StoredRevision {
  const { customer, wishes, guarantee, raw, rooms, ...stay } = rev as BookingRevisionPayload;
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

/** A late word on a stay whose guest was forgotten: its dates and its money, and nobody in it (GST-6). */
export const ofNobody = (rev: BookingRevisionPayload): BookingRevisionPayload =>
  withGuest(rev, { name: "", surname: "" }, []);

const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Who booked according to the channel's own message; null when it does not say. */
export function customerIn(raw: unknown): BookingRevisionPayload["customer"] | null {
  const { customer } = object(object(raw).attributes);
  const who = whoBooked(object(customer));
  return who.name || who.surname || who.email || who.phone ? who : null;
}

/**
 * The channel's message as it is sealed and kept for a dispute: all of it but the card, which has to
 * be forgotten sooner, also where somebody typed it into a wish. A booking made here came with no
 * message.
 */
export function withoutCard(raw: unknown): unknown {
  const message = object(raw);
  if (!("attributes" in message)) return null;
  const { guarantee, ...attributes } = object(message.attributes);
  const { notes, rooms } = attributes;
  return {
    ...message,
    attributes: {
      ...attributes,
      ...(typeof notes === "string" ? { notes: maskCardNumbers(notes) } : {}),
      ...(Array.isArray(rooms) ? { rooms: rooms.map(withoutTypedCard) } : {}),
    },
  };
}

function withoutTypedCard(room: unknown): unknown {
  const r = object(room);
  const { free_text: text, room_remarks: remarks } = object(r.meta);
  const typed = {
    ...(typeof text === "string" ? { free_text: maskCardNumbers(text) } : {}),
    ...(Array.isArray(remarks)
      ? {
          room_remarks: remarks.map((x: unknown) =>
            typeof x === "string" ? maskCardNumbers(x) : x,
          ),
        }
      : {}),
  };
  return Object.keys(typed).length > 0 ? { ...r, meta: { ...object(r.meta), ...typed } } : room;
}

/**
 * A row from before the history was kept without names, made like one written today. On which terms
 * the channel sold its rooms was only in its message then; it names nobody and says what an unmapped
 * booking is about, so it stays readable. What the guest said and where they live stood nowhere
 * else either: it comes along for the booking.
 */
export function asKeptToday(
  normalised: StoredRevision | BookingRevisionPayload,
  raw: unknown,
): {
  normalised: StoredRevision;
  message: unknown;
  told: GuestTold;
  home: ReturnType<typeof whereFrom>;
} {
  const kept = withoutGuest(normalised);
  const attributes = object(object(raw).attributes);
  const told = toldWhenBooking(attributes);
  const terms = Array.isArray(attributes.rooms)
    ? attributes.rooms.map((r) => roomTerms(object(r).meta, kept.currency))
    : [];
  return {
    normalised: {
      ...(told.arrivalHour ? { arrivalHour: told.arrivalHour } : {}),
      ...kept,
      rooms: kept.rooms.map((room, i) => {
        const meta = { ...terms[i], ...room.meta };
        return Object.keys(meta).length > 0 ? { ...room, meta } : room;
      }),
    },
    message: withoutCard(raw),
    told,
    home: whereFrom(object(attributes.customer)),
  };
}
