import type { GuideSectionKind, PropertyGuide } from "../guides/types.js";
import type { StayOffer, TimeOfferKind } from "../upsells/types.js";

/**
 * The inbox autopilot (spec 09 §9.11). It reads what a guest wrote, sentence by sentence, and
 * answers only when it understood every one of them and the host has already written the answer:
 * in the guest guide, the property's settings, the listing or the booking itself. Anything else
 * is left to a person, with the reason and a draft of the part it could answer.
 *
 * It never writes a sentence of its own about the property, so it cannot invent one. That is
 * the promise the settings page makes, and `decide` is where it is kept.
 *
 * Personas: the owner-operator who sleeps at night, `guest_relations` with a full inbox
 * (spec 02 §2.2).
 */

/** What it may answer. The order is the order of the settings page. */
export const AUTOPILOT_TOPICS = [
  "check_in_time",
  "early_check_in",
  "door",
  "address",
  "parking",
  "wifi",
  "amenities",
  "heating",
  "house_rules",
  "local_tips",
  "check_out_time",
  "late_check_out",
  "leaving",
  "arrival_time",
  "emergency_contact",
  "stay",
  "hello",
] as const;
export type AutopilotTopic = (typeof AUTOPILOT_TOPICS)[number];

/**
 * What it leaves to a person, most pressing first: the first one found is the reason shown.
 * The two hours are the exception: where the host offers them, whether, from when and for how
 * much is a fact of the calendar (spec 10 §10.5a), and they are answered like any other topic.
 */
export const PERSON_TOPICS = [
  "emergency",
  "locked_out",
  "broken",
  "complaint",
  "refund",
  "cancellation",
  "luggage",
  "early_check_in",
  "late_check_out",
  "change",
  "extra_guests",
  "lost_item",
  "service",
  "availability",
  "payment",
  "price",
  "contact",
] as const;
export type PersonTopic = (typeof PERSON_TOPICS)[number];

/** The thing a question is about inside a topic: "pets" in the house rules, "iron" in the amenities. */
export const AUTOPILOT_SUBJECTS = [
  "pets",
  "smoking",
  "parties",
  "noise",
  "visitors",
  "children",
  "towels",
  "sheets",
  "pillows",
  "blankets",
  "shampoo",
  "soap",
  "toilet_paper",
  "hairdryer",
  "iron",
  "dishwasher",
  "washing_machine",
  "dryer",
  "breakfast",
  "coffee",
  "kettle",
  "oven",
  "hob",
  "microwave",
  "fridge",
  "freezer",
  "cookware",
  "kitchen",
  "air_conditioning",
  "netflix",
  "tv",
  "crib",
  "high_chair",
  "pool",
  "gym",
  "lift",
  "balcony",
  "garden",
  "barbecue",
  "workspace",
  "fireplace",
  "restaurants",
  "bars",
  "supermarket",
  "bakery",
  "beach",
  "airport",
  "metro",
  "bus",
  "train",
  "tram",
  "public_transport",
  "pharmacy",
  "museums",
  "bins",
] as const;
export type AutopilotSubject = (typeof AUTOPILOT_SUBJECTS)[number];

/** The languages it reads and answers in: the ones a guide can be written in. */
export const AUTOPILOT_LANGUAGES = ["en", "fr", "es", "pt", "ar"] as const;
export type AutopilotLanguage = (typeof AUTOPILOT_LANGUAGES)[number];

/**
 * What kind of answer the question wants. "Is there parking?" is happy with a yes; "is it
 * free?" needs a price in the text, "how far?" a number, "until when?" a time of day,
 * "how does it work?" something to do, "what's the code?" a code. `open` is any other
 * question that a yes would not answer.
 */
export type Wants = "exists" | "cost" | "distance" | "time" | "how" | "code" | "open";

/** One sentence (or half of one) and what it was taken to mean. */
export type Reading = {
  /** The guest's own words. Personal data: sealed wherever it is stored. */
  text: string;
} & (
  | {
      kind: "ask";
      topic: AutopilotTopic;
      subject: AutopilotSubject | null;
      wants: Wants;
      /** "We land at 23:00": the time they said, `HH:MM`. */
      time: string | null;
      /** Words it does not know. The answer has to contain them, or it is not the answer. */
      rest: readonly string[];
    }
  | { kind: "person"; topic: PersonTopic }
  /** Hello, thank you, "we are travelling with our kids": nothing to answer. */
  | { kind: "talk"; thanks: boolean; left: boolean }
  | { kind: "unclear"; words: readonly string[] }
);

/** Where the words of an answer come from. */
export type AnswerSource =
  "guide" | "settings" | "listing" | "booking" | "code" | "offers" | "check_in";

export interface AnswerPart {
  topic: AutopilotTopic | PersonTopic;
  subject: AutopilotSubject | null;
  source: AnswerSource;
  /** The guide section quoted, when the guide is the source. */
  section: GuideSectionKind | null;
  text: string;
}

/** Why a message was left to a person, or an answer was not sent on its own. */
export type HoldReason =
  | { kind: "person"; topic: PersonTopic }
  | { kind: "has_files" }
  /** Not one of the languages it reads; `null` when it could not be told. */
  | { kind: "language"; language: string | null }
  | { kind: "long" }
  /** The words that were not understood; empty when it is the sentence as a whole. */
  | { kind: "unclear"; text: string; words: readonly string[] }
  /** Asked and understood, but the host has not written the answer anywhere. */
  | { kind: "not_written"; topic: AutopilotTopic; subject: AutopilotSubject | null }
  /** Written, but only in another language than the guest's. */
  | { kind: "guide_language"; language: AutopilotLanguage }
  /** The guest page does not show this yet either (GUIDE-2). */
  | { kind: "too_early"; topic: AutopilotTopic }
  /** Codes and addresses are for people with a stay ahead of them. */
  | { kind: "no_stay"; why: "inquiry" | "cancelled" | "over" }
  | { kind: "asked_again"; topic: AutopilotTopic }
  | { kind: "too_many" }
  | { kind: "team_is_talking" }
  | { kind: "paused" }
  | { kind: "topic_off"; topic: AutopilotTopic }
  /** The answer names a price, and the channel wants the guest to be asked for it there. */
  | { kind: "paid_there"; topic: TimeOfferKind; channel: string }
  | { kind: "team_hours" }
  | { kind: "drafts_only" };
export type HoldKind = HoldReason["kind"];

export type AutopilotMode = "off" | "draft" | "send";
export const AUTOPILOT_MODES: readonly AutopilotMode[] = ["off", "draft", "send"];

export interface AutopilotSettings {
  mode: AutopilotMode;
  /** Topics it may send without a person; the others stop at a draft. */
  topics: readonly AutopilotTopic[];
  /** Property-local hours in which it sends on its own; `null` is day and night. */
  hours: { from: string; to: string } | null;
  /** How long an answer waits before it goes out, so a person can stop it. */
  waitMinutes: number;
  /** Something is broken: open a maintenance issue from the guest's words. */
  openIssues: boolean;
  /** Something is broken: tell the guest straight away that it was passed on. */
  acknowledge: boolean;
  /** Answer from a guide in another language when the guest's own is not written. */
  otherLanguage: boolean;
  /** The last line of every automatic answer; empty leaves it out. */
  signature: string;
}

export const DEFAULT_AUTOPILOT: AutopilotSettings = {
  mode: "off",
  topics: AUTOPILOT_TOPICS,
  hours: null,
  waitMinutes: 2,
  openIssues: true,
  acknowledge: true,
  otherLanguage: false,
  signature: "",
};

export interface AutopilotStay {
  arrivalDate: string;
  departureDate: string;
  guests: number;
  cancelled: boolean;
}

/** What this stay could be given right now (spec 10 §10.5a), and how the guest takes it. */
export interface AutopilotOffers {
  list: readonly StayOffer[];
  currency: string;
  /** What applies when nothing is agreed: the house times. */
  times: { checkIn: string; checkOut: string };
  /** The guest's own page, where a time is chosen; `null` where a channel wants no links. */
  page: string | null;
  /** The channel on which money for extras is asked for, by its name for people. */
  paidOn: string | null;
}

/** Everything a decision is made from. No repository, no clock: the caller gathers it. */
export interface AutopilotFacts {
  nowIso: string;
  timezone: string;
  /** What the guest wrote since anybody last answered, oldest first. */
  messages: ReadonlyArray<{ text: string; hasFiles?: boolean }>;
  /** The language the channel gives for the guest, when it does. */
  guestLanguage: string | null;
  guestFirstName: string;
  /** An inquiry has no stay yet, so it gets no address, code or Wi-Fi password. */
  stay: AutopilotStay | null;
  /** `null` when the host offers nothing here, or nobody worked it out. */
  offers?: AutopilotOffers | null;
  property: {
    /** The house times, or the ones agreed for this stay. */
    checkInTime: string | null;
    checkOutTime: string | null;
    address: string | null;
    /** The listing's amenities, as the host typed or imported them. */
    amenities: readonly string[];
    /** Which hours the host offers here at all. */
    offers?: Readonly<Record<TimeOfferKind, boolean>>;
  };
  guides: readonly PropertyGuide[];
  /** The window in which the guest page shows the code and the Wi-Fi (GUIDE-2). */
  access: {
    open: boolean;
    code: string | null;
    /** The guest's link to the online check-in, while the way in waits for it (spec 10 §10.6a). */
    checkIn?: string | null;
  };
  /** Somebody has already answered on this thread, whoever it was. */
  answeredBefore: boolean;
  /** What it answered here in the last two days (`topicKey`): asked again means it did not help. */
  answered: readonly string[];
  /** Automatic answers sent here in the last 24 hours. */
  sentToday: number;
  /** When a person of the team last wrote here. */
  teamWroteAt: string | null;
  /** The guest was already told today that something was passed on. */
  acknowledged: boolean;
  paused: boolean;
}

/** Glue sentences, in the language of the answer: core holds no copy (spec 14 §14.3). */
export interface AutopilotPhrases {
  greeting: (firstName: string) => string;
  checkIn: (time: string) => string;
  checkOut: (time: string) => string;
  address: (address: string) => string;
  code: (code: string) => string;
  /** The door code and the rest come once the online check-in is done, and where to do it. */
  checkInFirst: (link: string) => string;
  wifiName: string;
  wifiPassword: string;
  emergencyPhone: string;
  /** "Yes, there is a pool and a gym." */
  has: (things: readonly string[]) => string;
  things: Partial<Record<AutopilotSubject | "wifi" | "parking" | "heating", string>>;
  /** "Yes, pets are welcome.", for what a listing allows rather than has. */
  allowed: Partial<Record<AutopilotSubject, string>>;
  stay: (s: {
    arrivalDate: string;
    departureDate: string;
    nights: number;
    guests: number;
  }) => string;
  arrivalNoted: (time: string) => string;
  /**
   * Whether the guest can come earlier or leave later: the hours with their prices, or why not
   * and which time applies. `null` when there is nothing to say about it.
   */
  offer: (
    offer: StayOffer,
    how: {
      currency: string;
      /** The arrival or the departure day. */
      day: string;
      /** The time that applies when nothing is agreed. */
      standard: string;
      page: string | null;
    },
  ) => string | null;
  /** First contact with nothing asked; the arrival day when there is a stay. */
  hello: (arrivalDate: string | null) => string;
  acknowledged: string;
  /** Same, with the number to ring when it cannot wait. */
  acknowledgedUrgent: (phone: string) => string;
}

export const ISSUE_CATEGORIES = [
  "plumbing",
  "electricity",
  "heating",
  "internet",
  "appliance",
  "access",
  "pests",
  "cleaning",
  "general",
] as const;
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];

export interface GuestIssue {
  category: IssueCategory;
  severity: "normal" | "high" | "urgent";
  /** The guest's own sentence. */
  text: string;
}

export interface AutopilotDecision {
  /** `answer`: every sentence is covered. `hold`: a person has to. `close`: nothing to answer. */
  action: "answer" | "hold" | "close";
  /** It may act on its own; otherwise `reasons` says what stopped it. */
  send: boolean;
  /** Most important first; empty only when it acts on its own. */
  reasons: readonly HoldReason[];
  readings: readonly Reading[];
  parts: readonly AnswerPart[];
  /** The text for the guest, or `null` when nothing in the message could be answered. */
  draft: string | null;
  /** The draft leaves part of the message unanswered. */
  partial: boolean;
  /** What was asked and is written nowhere: the list the host fills in once. */
  missing: ReadonlyArray<{ topic: AutopilotTopic; subject: AutopilotSubject | null }>;
  /** ISO 639-1 of the message, `null` when it could not be told. */
  language: string | null;
  answerLanguage: AutopilotLanguage;
  issue: GuestIssue | null;
  /** Sent at once when something is broken and the settings allow it. It is not an answer. */
  acknowledgement: string | null;
  /** "We arrive at 23:00", to write on the stay. */
  arrivalTime: string | null;
  /** "We just left, the keys are in the box": the cleaner can start. */
  left: boolean;
}
