import type { Id } from "../shared/id.js";

export type TaskType = "changeover" | "departure" | "mid_stay" | "deep" | "inspection" | "linen";
export type TaskState =
  "planned" | "assigned" | "accepted" | "on_site" | "done" | "inspected" | "cancelled";

/** A stay on a unit, the input of turnover planning (spec 08 §8.6). */
export interface Stay {
  bookingId: string;
  unitId: string;
  arrivalDate: string;
  departureDate: string;
  /** `no_show`: nobody came, so the unit is as clean as it was. */
  status: "new" | "modified" | "cancelled" | "no_show";
  /**
   * For places sold in more than one way (spec 06 §6.2a), as room type ids: everything the stay
   * sleeps in (`uses`), and what of that it takes every unit of (`fills`).
   */
  uses?: readonly string[];
  fills?: readonly string[];
  /** Booked through a listing somebody else plans the cleaning of: it only gets in the way here. */
  elsewhere?: boolean;
}

/** What planning produces: one task per (unit, date, type) (spec 03 §3.6 TurnoverTask). */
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
  /** Minutes a standard clean takes; the same-day window ends this long before check-in plus travel. */
  cleanMinutes?: number;
  travelMinutes?: number;
}

export interface ExistingTask extends PlannedTask {
  id: string;
  state: TaskState;
  assigneeId: string | null;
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

/** Where something is. `null` when nobody entered it: most listings and crews have no coordinates. */
export interface Whereabouts {
  lat: number | null;
  lng: number | null;
}
export interface RoutePoint extends Whereabouts {
  id: string;
  /** ISO instant by which the task must be done. */
  deadline: string;
  durationMinutes: number;
}
export interface RouteWorker extends Whereabouts {
  id: string;
  /** ISO instant the worker can start. */
  startsAt: string;
  capacityMinutes: number;
}
export interface RouteStop {
  taskId: string;
  sequence: number;
  travelMinutesEstimate: number;
  etaStart: string;
  etaEnd: string;
  late: boolean;
}
export interface RoutePlan {
  workerId: string;
  stops: RouteStop[];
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
}

export type FolioLineKind =
  | "room"
  | "extra"
  | "cleaning_fee"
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
export interface Payment {
  id: Id;
  method: PaymentMethod;
  amountMinor: number;
  receivedAt: string;
  /**
   * `captured`: money in. `refunded` with a negative amount: money given back, `refundOf` names
   * the payment it came from. `refunding` / `failed`: a refund on its way, or one the card
   * processor refused. `held` / `released`: a deposit from before deposits had a table of their own.
   */
  state: "captured" | "held" | "released" | "refunded" | "refunding" | "failed";
  reason?: string;
  /** The payment this row gives money back from. */
  refundOf?: Id;
  /** The card processor's name for it: only such a payment can be given back to the card. */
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
