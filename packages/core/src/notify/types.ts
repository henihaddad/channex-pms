import { isTimeZone } from "../shared/zone-time.js";

/**
 * What people are told of while they are not looking (spec 09 §9.11): a guest, a channel, a
 * cleaner or an owner did something, and somebody can act on it. What a person or a colleague
 * types here is never announced.
 */

/** What a person can switch on and off, in the order the settings show it. */
export const NOTICE_TOPICS = [
  "bookings",
  "requests",
  "messages",
  "reviews",
  "money",
  "channels",
  "cleaning",
  "ready",
  "problems",
  "owners",
  "my_work",
] as const;
export type NoticeTopic = (typeof NOTICE_TOPICS)[number];

/** Every kind of notice there is, and the topic it belongs to. */
export const NOTICE_KINDS = {
  booking_new: "bookings",
  /** Many at once: a channel just connected brings the bookings it already has. */
  bookings_new: "bookings",
  booking_changed: "bookings",
  booking_cancelled: "bookings",
  /** The channel's room is not linked to one here, so nothing holds these nights yet. */
  booking_unplaced: "bookings",
  /** A channel sent a booking, or a change to one, that could not be read: the calendar has not got it. */
  booking_unread: "bookings",
  /** Two stays are on their way to the same rooms, or one to rooms that are closed. */
  double_booked: "bookings",
  /** Somebody the host does not want back has booked, or somebody with their name (spec 08 GST-5). */
  barred_guest: "bookings",
  request_new: "requests",
  request_ending: "requests",
  message_new: "messages",
  message_waiting: "messages",
  review_new: "reviews",
  payment_in: "money",
  card_refused: "money",
  /** It came when there was no use for it: the room had gone, or the stay was paid for twice. */
  payment_returned: "money",
  /** A guest has money to come that did not reach their card. */
  refund_refused: "money",
  payout_failed: "money",
  channel_stopped: "channels",
  channel_ending: "channels",
  sync_refused: "channels",
  /** The calendar of a site without a connection: what is booked there is not seen here. */
  calendar_unreadable: "channels",
  changeover_open: "cleaning",
  /** Somebody cannot do a clean they were given: it is nobody's again. */
  clean_declined: "cleaning",
  place_ready: "ready",
  problem_reported: "problems",
  repair_done: "problems",
  owner_blocked: "owners",
  owner_dispute: "owners",
  clean_given: "my_work",
  /** Many at once: a week handed out in one go. */
  cleans_given: "my_work",
  clean_changed: "my_work",
  clean_gone: "my_work",
  cleans_gone: "my_work",
  /** The evening before: everything they have tomorrow, in the order of the day. */
  cleans_tomorrow: "my_work",
  repair_given: "my_work",
} as const satisfies Record<string, NoticeTopic>;
export type NoticeKind = keyof typeof NOTICE_KINDS;

export const isNoticeKind = (k: string): k is NoticeKind => Object.hasOwn(NOTICE_KINDS, k);
export const topicOf = (k: NoticeKind): NoticeTopic => NOTICE_KINDS[k];

/** The hours of a clean, as a person was told them. */
export interface CleanTime {
  date: string;
  from: string;
  to: string;
}

/** One of the cleans somebody has on a day. */
export interface CleanOfDay {
  /** With the room, where the place has several. */
  place: string;
  clean: CleanTime;
  sameDay: boolean;
  /** Whoever has it has not said yes to it yet. */
  open: boolean;
}

/**
 * What a notice remembers: ids, dates and amounts. Never a guest's name or words: those are read
 * when the notice is, so they go when the guest's data goes.
 */
export interface NoticeFacts {
  /** The room, where the place has several. */
  unitId?: string;
  bookingId?: string | null;
  threadId?: string | null;
  messageId?: string | null;
  statementId?: string | null;
  /** The linked calendar it is about. */
  linkId?: string;
  /** The channel as the booking or the connection spells it; null for a direct booking. */
  channel?: string | null;
  /** The stay, or the nights it is about: arrival and departure. */
  from?: string;
  to?: string;
  /** What it was before, where that changed. */
  wasFrom?: string;
  wasTo?: string;
  minor?: number;
  wasMinor?: number;
  currency?: string;
  /** How many came at once, by channel. */
  each?: ReadonlyArray<readonly [channel: string | null, count: number]>;
  count?: number;
  /** An instant: a deadline, when something was done, since when somebody waits. */
  at?: string;
  /** When the place answers a message by itself, unless somebody is quicker. */
  goes?: string;
  /** Hours at the place, "HH:MM". */
  time?: string;
  /** The next guest's day, and hour. */
  next?: { date: string; time: string } | null;
  clean?: CleanTime;
  wasClean?: CleanTime;
  /** All the cleans of a day by their ids, in the order of the day. */
  cleans?: readonly string[];
  sameDay?: boolean;
  /** Out of ten, as every channel's reviews are kept. */
  rating?: number;
  /** Which of the ways a kind can happen. */
  why?: string;
  /** Tries so far. */
  tries?: number;
  /** Nothing does it by itself: somebody has to. */
  byHand?: boolean;
  /** Who did it, where that is somebody with an account or an owner. */
  by?: string | null;
}

/** What is looked up when a notice is read. */
export interface NoticeNames {
  /** The place, with its room where it has several. */
  place: string;
  /** Null when nobody knows it, or the reader may not see guests' names. */
  guest: string | null;
  /** A colleague's or an owner's name, or that of a site whose calendar is linked. */
  who: string | null;
  /** Somebody's own words: a message, a problem, a review. */
  words: string | null;
  /** The clock of the place. */
  zone: string;
  /** Of the cleans a notice names, those that are still its reader's, in order. */
  cleans?: readonly CleanOfDay[];
  /** Others may see where this stands: there is a name or words, and they are left out. */
  covered?: boolean;
}

/** What may stand on a screen that others can see: no guest's name, and nothing anybody wrote. */
export const inPublic = (names: NoticeNames): NoticeNames => ({
  ...names,
  guest: null,
  words: null,
  covered: true,
});

export interface Notice {
  kind: NoticeKind;
  facts: NoticeFacts;
  /** The row it is about: a booking, a conversation, a clean. */
  subjectId: string;
}

/** Whether a person hears of a topic on their devices, and by mail when they have not looked. */
export interface TopicWays {
  push: boolean;
  mail: boolean;
}

export interface QuietHours {
  on: boolean;
  /** "HH:MM" on the person's own clock; `to` is the first minute that is not quiet. */
  from: string;
  to: string;
}

export interface NoticeSettings {
  topics: Record<NoticeTopic, TopicWays>;
  /** Also of guests' messages that a place answers by itself in time (NOTIFY-10). */
  everyMessage: boolean;
  /** Others may see their screens: no guest's name on them, and nothing anybody wrote (NOTIFY-11). */
  discreet: boolean;
  quiet: QuietHours;
  /** The clock of the person's device; null until one told us. */
  zone: string | null;
}

/** Everything reaches a phone; a place being ready is good news that never needs a mail. */
const BOTH: TopicWays = { push: true, mail: true };
export const DEFAULT_NOTICE_SETTINGS: NoticeSettings = {
  topics: {
    bookings: BOTH,
    requests: BOTH,
    messages: BOTH,
    reviews: BOTH,
    money: BOTH,
    channels: BOTH,
    cleaning: BOTH,
    ready: { push: true, mail: false },
    problems: BOTH,
    owners: BOTH,
    my_work: BOTH,
  },
  everyMessage: false,
  discreet: false,
  quiet: { on: false, from: "22:00", to: "07:00" },
  zone: null,
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The settings as stored, with the usual ones wherever nothing was chosen: a topic added later is
 * on for everybody. `quiet` says what is usual for this person; a cleaner's evenings are quiet
 * unless they say otherwise.
 */
export function parseNoticeSettings(
  stored: unknown,
  usual: { quiet?: boolean } = {},
): NoticeSettings {
  const s = isObject(stored) ? stored : {};
  const topics = isObject(s.topics) ? s.topics : {};
  const quiet = isObject(s.quiet) ? s.quiet : {};
  const d = DEFAULT_NOTICE_SETTINGS;
  const yes = (v: unknown, or: boolean): boolean => (typeof v === "boolean" ? v : or);
  const hour = (v: unknown, or: string): string =>
    typeof v === "string" && CLOCK.test(v) ? v : or;
  return {
    topics: Object.fromEntries(
      NOTICE_TOPICS.map((t) => {
        const w = isObject(topics[t]) ? topics[t] : {};
        return [t, { push: yes(w.push, d.topics[t].push), mail: yes(w.mail, d.topics[t].mail) }];
      }),
    ) as Record<NoticeTopic, TopicWays>,
    everyMessage: yes(s.everyMessage, d.everyMessage),
    discreet: yes(s.discreet, d.discreet),
    quiet: {
      on: yes(quiet.on, usual.quiet ?? d.quiet.on),
      from: hour(quiet.from, d.quiet.from),
      to: hour(quiet.to, d.quiet.to),
    },
    zone: isTimeZone(s.zone) ? s.zone : null,
  };
}
