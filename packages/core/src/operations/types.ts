import type { Id } from "../shared/id.js";

export type TaskType =
  | "changeover"
  | "departure"
  | "mid_stay"
  /** Added by hand on a day nobody leaves or stays: after a repair, before a guest who comes late. */
  | "extra"
  | "deep"
  | "inspection"
  | "linen";
export type TaskState =
  "planned" | "assigned" | "accepted" | "on_site" | "done" | "inspected" | "cancelled";

/** A stay on a unit, the input of turnover planning (spec 08 §8.6). */
export interface Stay {
  /** Null for somebody of the house: an owner's own stay, or somebody of the team. */
  bookingId: string | null;
  unitId: string;
  arrivalDate: string;
  departureDate: string;
  status: "new" | "modified" | "cancelled";
  /** "HH:MM" agreed with this guest; the house times apply where there is none. */
  checkInTime?: string | null;
  checkOutTime?: string | null;
  /**
   * For places sold in more than one way (spec 06 §6.2a), as room type ids: everything the stay
   * sleeps in (`uses`), and what of that it takes every unit of (`fills`).
   */
  uses?: readonly string[];
  fills?: readonly string[];
  /** Booked through a listing somebody else plans the cleaning of: it only gets in the way here. */
  elsewhere?: boolean;
}

/** What planning produces: one task per unit, date and kind of clean (spec 03 §3.6 TurnoverTask). */
export interface PlannedTask {
  unitId: string;
  date: string;
  type: TaskType;
  /** Local times "HH:MM" on `date`; the hard window for same-day changeovers. */
  windowFrom: string;
  windowTo: string;
  isSameDay: boolean;
  departingBookingId: string | null;
  arrivingBookingId: string | null;
}

export interface PlanningOptions {
  checkOutTime?: string;
  checkInTime?: string;
  /** Mid-stay clean every N nights for long stays; 0 disables. */
  midStayCadenceNights?: number;
  /** A room is ready this long before the next guest may come, so that the cleaner is gone. */
  travelMinutes?: number;
}

export interface ExistingTask extends PlannedTask {
  id: string;
  state: TaskState;
  assigneeId: string | null;
  /** Somebody said that this one is not needed (OPS-12): not planned again for the same departure. */
  skipped?: boolean;
}

export interface ReplanResult {
  create: PlannedTask[];
  cancel: ExistingTask[];
  /** Kept tasks whose window or booking links changed; assignees must hear about it (OPS-3). */
  changed: Array<{ task: ExistingTask; next: PlannedTask }>;
  unchanged: ExistingTask[];
}

export interface ChecklistItem {
  key: string;
  label: string;
  requiresPhoto: boolean;
}
export interface ChecklistProgress {
  key: string;
  done: boolean;
  photoRef?: string;
}

export interface CredentialWindow {
  validFrom: string;
  validTo: string;
}

export type FolioLineKind =
  | "room"
  | "extra"
  | "cleaning_fee"
  | "linen_fee"
  | "pet_fee"
  | "extra_guest_fee"
  /** Any other fee of the property, named by it. */
  | "fee"
  | "tourist_tax"
  | "tax"
  | "damage"
  | "cancellation_fee"
  | "no_show_fee"
  | "adjustment";
export interface FolioLine {
  id: Id;
  kind: FolioLineKind;
  description: string;
  date: string;
  /** Minor units; negative for credits. */
  amountMinor: number;
  /** For room lines: the night this posts for; the idempotency key of daily close. */
  postingKey?: string;
}
export type PaymentMethod = "card" | "cash" | "bank_transfer" | "ota_collected" | "virtual_card";
/**
 * Money in, or money back; a damage deposit is neither (`deposit.ts`). What goes back to a card is
 * `refunding` from the moment it is decided and `refunded` once the processor has done it; one it
 * would not do is `failed`, and the guest still has that money to come.
 */
export type PaymentState = "captured" | "refunding" | "refunded" | "failed";
export interface Payment {
  id: Id;
  method: PaymentMethod;
  /** Negative for money that went back to the guest. */
  amountMinor: number;
  receivedAt: string;
  state: PaymentState;
  reason?: string;
  /** For a refund: the payment it gives back, in whole or in part. */
  refundOf?: string;
  /** The payment provider's own id, when it was taken online. */
  providerRef?: string;
  /** For a refund that failed: what the processor said. */
  lastError?: string;
}

export interface TouristTaxRule {
  /** Per person per night in minor units. */
  perPersonPerNightMinor: number;
  /** Guests younger than this pay nothing. */
  exemptUnderAge?: number;
  /** Nights after this many are free. */
  maxNights?: number;
}
