import type { BookingRevisionPayload } from "../connectivity/port.js";

export type MappingState = "mapped" | "unmapped_room" | "unmapped_rate";

/** The booking projection: what the ordered revisions fold to (spec 03 §3.5). */
export interface BookingProjection {
  bookingId: string;
  channexBookingId: string;
  propertyId: string;
  status: "new" | "modified" | "cancelled";
  arrivalDate: string;
  departureDate: string;
  currency: string;
  totalAmountMinor: number;
  otaCommissionMinor: number | null;
  /** `ota` when the guest paid the channel, `property` when we collect, null when unstated. */
  paymentCollect: "property" | "ota" | null;
  paymentType: "credit_card" | "bank_transfer" | null;
  otaName: string;
  otaReservationCode: string;
  mappingState: MappingState;
  rooms: Array<{
    /** The stored room this is, which keeps its unit, check-in and notes. Absent for a new one. */
    id?: string;
    /** Where the guest stays: what the channel booked, unless a person mapped or moved it. */
    roomTypeId: string | null;
    /** What the channel booked, when that is something else. */
    channelRoomTypeId?: string | null;
    ratePlanId: string | null;
    checkinDate: string;
    checkoutDate: string;
    days: Record<string, number>;
    occupancy: { adults: number; children: number; infants: number; ages?: number[] };
    guests: Array<{ name: string; surname: string }>;
    /** Somebody here said that nobody came for it: its nights are free again (spec 08 §8.10). */
    absent?: boolean;
  }>;
  customer: BookingRevisionPayload["customer"];
  /** When they are expected, "HH:MM": said last by the channel, by the guest or by somebody here. */
  arrivalHour?: string;
  /** What the channel said about it last: it counts again only when it says something else. */
  channelArrivalHour?: string;
  /** What the guest asked for when booking, a wish per line. */
  wishes?: string[];
  /** Ordering key of the last applied revision: (inserted_at, system_id). */
  lastInsertedAt: string;
  lastSystemId: string;
  lastRevisionId: string;
  /** What the store held when this was read. Written back on something newer, it is refused. */
  version?: string;
}

/** What changed between the previous projection and this revision; consumers subscribe to this (spec 03 §3.5). */
export interface RevisionDiff {
  first: boolean;
  statusChanged: { from: string | null; to: string } | null;
  datesChanged: {
    from: { arrival: string; departure: string } | null;
    to: { arrival: string; departure: string };
  } | null;
  amountChanged: boolean;
  arrivalHourChanged?: { from: string | null; to: string };
  /** The guest asked for something else. What it is stands sealed on the booking, not here. */
  wishesChanged?: true;
  /** Rooms nobody had come for, by id, whose guests are expected after all (spec 08 §8.10). */
  expectedAgain?: string[];
  /** Room nights that became booked or freed, one entry per room. */
  nightsAdded: Array<{ roomTypeId: string | null; date: string }>;
  nightsRemoved: Array<{ roomTypeId: string | null; date: string }>;
  mappingState: MappingState;
}
