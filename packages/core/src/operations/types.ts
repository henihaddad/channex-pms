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
  status: "new" | "modified" | "cancelled";
  /** Agreed for this stay instead of the house times (spec 10 §10.5a). */
  checkIn?: string | null;
  checkOut?: string | null;
  /**
   * Arrives in these rooms under another listing (spec 06 §6.7b: a floor of a house that is also
   * sold whole). The clean has to be ready for them; the one after they leave is planned there.
   */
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

/** A spot on the map; null when nobody has put it there. */
export interface Spot {
  lat: number | null;
  lng: number | null;
}
export interface RoutePoint extends Spot {
  id: string;
  /** The listing: two flats of one house are next door to each other, on the map or not. */
  place?: string;
  /** ISO instant by which the task must be done. */
  deadline: string;
  durationMinutes: number;
  /** Whose clean it is already: it stays theirs, and only finds its place in their day. */
  workerId?: string | null;
  /** Who was asked and could not. */
  declinedBy?: readonly string[];
}
/** The spot is where their day begins. */
export interface RouteWorker extends Spot {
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
  /**
   * The same code for other hours: a late check-out, an extra night. A lock that cannot do it
   * leaves this out, and the guest gets a new code instead.
   */
  move?(input: {
    unitRef: string;
    providerRef: string | null;
    window: CredentialWindow;
  }): Promise<void>;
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
  /** What came in. A refund is a payment of its own with the amount below zero. */
  amountMinor: number;
  receivedAt: string;
  /** Captured, or a held deposit (pre-authorisation) not yet captured. */
  state: "captured" | "held" | "released" | "refunded";
  reason?: string;
  /** Taken by the payment service, so that is where it can be sent back from. */
  online?: boolean;
  /** On a refund: the payment that it gives back, or a part of. */
  refundOf?: Id;
}

export interface TouristTaxRule {
  /** Per person per night in minor units. */
  perPersonPerNightMinor: number;
  /** Guests younger than this pay nothing. */
  exemptUnderAge?: number;
  /** Nights after this many are free. */
  maxNights?: number;
}
