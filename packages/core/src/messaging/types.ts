import type { DoorCode } from "../operations/way-in.js";
import type { PostalAddress } from "../shared/address.js";

/** Channel code (`booking_com`, `airbnb`, `expedia`, `direct`, …); open string so new adapters need no core change. */
export type ThreadProvider = string;
export type ThreadState = "open" | "closed" | "no_reply_needed";
export type ThreadKind = "booking" | "inquiry";

export interface Thread {
  id: string;
  propertyId: string;
  provider: ThreadProvider;
  bookingId: string | null;
  guestId: string | null;
  kind: ThreadKind;
  state: ThreadState;
  unreadCount: number;
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  firstResponseDueAt: string | null;
  assigneeId: string | null;
  snoozedUntil: string | null;
  tags: string[];
  guestLanguage: string | null;
  /** False when the guest only said thank you (spec 09 §9.2a); left out means an answer is due. */
  answerNeeded?: boolean;
  /** A reply is written and waits for its time to go out. */
  scheduledReplyAt?: string | null;
}

/**
 * MSG-6: a guest message and an internal note are different types. Nothing
 * that talks to a provider accepts an InternalNote; the compiler refuses it and
 * `assertSendable` refuses it at runtime for anything that slipped past typing.
 */
export interface GuestMessage {
  kind: "guest_message";
  threadId: string;
  direction: "inbound" | "outbound";
  authorType: "guest" | "staff" | "system" | "automation";
  authorId: string | null;
  body: string;
  sentAt: string;
  providerMessageId: string | null;
  deliveryState: "queued" | "sent" | "failed" | "received" | "scheduled" | "held";
  templateId?: string | null;
  automationRuleId?: string | null;
}
export interface InternalNote {
  kind: "note";
  threadId: string;
  authorId: string;
  body: string;
  sentAt: string;
}
export type ThreadEntry = GuestMessage | InternalNote;

export interface OutboundDraft {
  threadId: string;
  body: string;
  attachmentIds?: string[];
}

export interface SlaTargets {
  firstResponseMinutes: number;
  resolutionHours: number;
}
export const DEFAULT_SLA: SlaTargets = { firstResponseMinutes: 30, resolutionHours: 24 };

export type InboxView =
  | "needs_reply"
  | "breaching_sla"
  | "assigned_to_me"
  | "unassigned"
  | "inquiries"
  | "arriving"
  | "in_house"
  | "snoozed"
  | "closed"
  | "all";

export interface ChannelCapabilities {
  attachments: boolean;
  closeThread: boolean;
  noReplyNeeded: boolean;
  messaging: boolean;
}

export interface MessageTemplate {
  id: string;
  name: string;
  category: string;
  locale: string;
  channelScope: string[] | null;
  body: string;
}

/** Written out in the template's own language when the message is made. */
export interface TemplateAmount {
  minor: number;
  currency: string;
}

export interface TemplateContext {
  /** Where the place is: an hour in a message is the hour there. */
  timezone?: string;
  guest: { first_name: string; last_name?: string; language?: string };
  booking?: {
    /** Nights as ISO dates; the message says "Sunday 4 October 2026". */
    arrival: string;
    departure: string;
    nights: number;
    /** Everything the guest pays, fees and taxes inside. */
    total: TemplateAmount;
    reference: string;
    /** What is still to pay to the host; absent when nothing is. */
    balance?: TemplateAmount;
  };
  unit?: {
    name?: string;
    wifi_name?: string;
    wifi_password?: string;
    access_instructions?: string;
  };
  property: {
    name: string;
    /** As it is stored; the message writes it on one line, in its own language. */
    address?: PostalAddress;
    check_in_time?: string;
    check_out_time?: string;
    contact_phone?: string;
  };
  /** The codes this guest has: the front door's, and the room's where it has one of its own. */
  access?: { codes?: readonly DoorCode[]; valid_from?: string; valid_to?: string };
  /**
   * Fields that mean nothing for this guest: somebody who is let in has no code. Lines that carry
   * one are left out, not reported as missing.
   */
  unneeded?: readonly string[];
  /** The property's guest guide, flattened by `guideVariables` (spec 10 §10.6b). */
  guide?: Readonly<Record<string, string>>;
  /** Who writes: the name the host signs with, as in the letters (MSG-20). */
  host?: { name?: string };
}

export const AUTOMATION_TRIGGERS = [
  "booking_confirmed",
  "before_arrival",
  "access_window",
  "place_ready",
  "checked_in",
  "after_arrival",
  "mid_stay",
  "checkout_day",
  "after_departure",
  "booking_cancelled",
  "inquiry_received",
  "message_outside_hours",
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

/** Who gets it. Nothing chosen means everybody. */
export interface RuleConditions {
  providers?: string[];
  propertyIds?: string[];
  minNights?: number;
  maxNights?: number;
  /** Leave out guests who book when its moment has already passed; they get it at once otherwise. */
  skipLate?: boolean;
  /** Only when the night before the arrival, or after the departure, could still be sold to them. */
  freeBefore?: boolean;
  freeAfter?: boolean;
}

/** One automatic message of the guest journey (spec 09 §9.5). */
export interface AutomationRule {
  id: string;
  name: string;
  /** Rises with every change; each message sent names the version it was written from (AUTO-4). */
  version: number;
  trigger: AutomationTrigger;
  /** Days before the arrival or the departure, or after them; `MOMENTS` says which. */
  offsetDays?: number;
  /** "HH:MM" on the clock of the place. */
  atLocalTime?: string;
  conditions?: RuleConditions;
  /** What it says, per language; `mainLocale` is read by guests whose language is not there. */
  texts: Readonly<Record<string, string>>;
  mainLocale: string;
  /** Not between these hours; for `message_outside_hours`, the hours when nobody answers. */
  quietHours?: { from: string; to: string };
  enabled: boolean;
  /** Moments before this one are left alone: the message was switched on later. */
  since?: string | null;
}
