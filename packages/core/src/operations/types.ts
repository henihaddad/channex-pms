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

export type CredentialType = "door_code" | "lockbox" | "smart_lock" | "key_handover";
export interface CredentialWindow {
  validFrom: string;
  validTo: string;
}

/** The lock port (spec 08 §8.4): a smart-lock integration or manual code entry. */
export interface LockProvider {
  issue(input: {
    unitRef: string;
    bookingId: string;
    window: CredentialWindow;
    type: CredentialType;
  }): Promise<{ value: string; providerRef: string | null }>;
  revoke(input: { unitRef: string; providerRef: string | null }): Promise<void>;
  /**
   * Move an issued code's window without changing the code, for a guest who agreed another hour.
   * A lock that cannot do it leaves this out, and the code is replaced instead.
   */
  extend?(input: { unitRef: string; providerRef: string; window: CredentialWindow }): Promise<void>;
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
/** Captured, or a held deposit (pre-authorisation) not yet captured. */
export type PaymentState = "captured" | "held" | "released" | "refunded";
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
}

export interface TouristTaxRule {
  /** Per person per night in minor units. */
  perPersonPerNightMinor: number;
  /** Guests younger than this pay nothing. */
  exemptUnderAge?: number;
  /** Nights after this many are free. */
  maxNights?: number;
}
