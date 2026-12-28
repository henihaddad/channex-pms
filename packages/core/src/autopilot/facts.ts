import { accessRevealOpen } from "../booking-engine/search.js";
import type { PropertyGuide } from "../guides/types.js";
import { dayIn, LocalDate } from "../shared/local-date.js";
import { topicKey } from "./answer.js";
import { decide } from "./decide.js";
import type { TimeOfferKind } from "../upsells/types.js";
import type {
  AutopilotDecision,
  AutopilotFacts,
  AutopilotLanguage,
  AutopilotOffers,
  AutopilotPhrases,
  AutopilotSettings,
  AutopilotStay,
} from "./types.js";

const HOUR = 3_600_000;
/** Asked again within this time means the first answer did not help. */
export const ASKED_AGAIN_HOURS = 48;
/** Guests write in bursts: messages closer together than this are one. */
export const BURST_MINUTES = 10;

/** A conversation as it is stored, opened, oldest message first. */
export interface AutopilotThread {
  id: string;
  propertyId: string;
  guestName: string | null;
  guestLanguage: string | null;
  pausedUntil: string | null;
  stay: AutopilotStay | null;
  /** The door code of the stay, when it has one, and when it works. */
  access: { code: string | null; validFrom: string; validTo: string | null } | null;
  /** The way in waits for the online check-in, and the guest's link to it when there is one. */
  waits?: { link: string | null } | null;
  /** Times agreed for this stay instead of the house times. */
  times?: { checkIn: string | null; checkOut: string | null };
  offers?: AutopilotOffers | null;
  messages: readonly AutopilotMessage[];
  /** What it already sent here on its own. */
  sent: ReadonlyArray<{ topics: readonly string[]; at: string }>;
  /** Somebody said then that what the guest had written needs no answer. */
  closedAt?: string | null;
}

export interface AutopilotMessage {
  id: string;
  from: "guest" | "staff" | "automation";
  text: string;
  sentAt: string;
  hasFiles: boolean;
  /** "We have passed this on": it answers nothing. */
  holding: boolean;
  /** A rule sent it at its hour, whatever the guest had just asked: no answer either (AUTO-3c). */
  byRule?: boolean;
}

/** The words of a person, or an answer of the autopilot. */
const isAnswer = (m: AutopilotMessage): boolean => m.from !== "guest" && !m.holding && !m.byRule;

/** What the answers are made from: the same for every conversation of a property. */
export interface AutopilotProperty {
  timezone: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  address: string | null;
  amenities: readonly string[];
  offers?: Readonly<Record<TimeOfferKind, boolean>>;
  guides: readonly PropertyGuide[];
  /** Hours before the stay in which the guest page shows the code and the Wi-Fi (GUIDE-2). */
  revealHours: number;
}

/** Whether the guest page shows the sensitive sections: the code's own window, or the stay's. */
function accessOpen(thread: AutopilotThread, property: AutopilotProperty, nowIso: string): boolean {
  if (thread.waits) return false;
  if (thread.access) {
    const { validFrom, validTo } = thread.access;
    return accessRevealOpen(nowIso, validFrom, validTo, property.revealHours);
  }
  if (!thread.stay) return false;
  const today = dayIn(nowIso, property.timezone);
  const opens = LocalDate.parse(thread.stay.arrivalDate).minusDays(
    Math.ceil(property.revealHours / 24),
  );
  return today >= opens.toString() && today <= thread.stay.departureDate;
}

/**
 * The facts of a conversation at a moment, from its messages up to then; `null` when nothing
 * is waiting for an answer. The worker asks for now, the look-back for last Tuesday.
 */
export function factsAt(
  thread: AutopilotThread,
  property: AutopilotProperty,
  nowIso: string,
): { messageId: string; facts: AutopilotFacts } | null {
  const now = Date.parse(nowIso);
  const within = (iso: string, hours: number) => {
    const age = now - Date.parse(iso);
    return age >= 0 && age < hours * HOUR;
  };
  const past = thread.messages.filter((m) => Date.parse(m.sentAt) <= now);
  const closed = thread.closedAt ? Date.parse(thread.closedAt) : 0;
  const waiting = past
    .slice(past.findLastIndex(isAnswer) + 1)
    .filter((m) => m.from === "guest" && (m.text.trim() !== "" || m.hasFiles))
    .filter((m) => closed > now || Date.parse(m.sentAt) > closed);
  const newest = waiting.at(-1);
  if (!newest) return null;
  const first = (thread.guestName ?? "").trim().split(/\s+/u)[0] ?? "";
  return {
    messageId: newest.id,
    facts: {
      nowIso,
      timezone: property.timezone,
      messages: waiting.map((m) => ({ text: m.text, hasFiles: m.hasFiles })),
      guestLanguage: thread.guestLanguage,
      guestFirstName: /^guest$/iu.test(first) ? "" : first,
      stay: thread.stay,
      offers: thread.offers ?? null,
      property: {
        checkInTime: thread.times?.checkIn ?? property.checkInTime,
        checkOutTime: thread.times?.checkOut ?? property.checkOutTime,
        address: property.address,
        amenities: property.amenities,
        ...(property.offers ? { offers: property.offers } : {}),
      },
      guides: property.guides,
      access: {
        open: accessOpen(thread, property, nowIso),
        code: thread.access?.code ?? null,
        checkIn: thread.waits?.link ?? null,
      },
      answeredBefore: past.some((m) => m.from !== "guest" && !m.holding),
      answered: thread.sent.filter((s) => within(s.at, ASKED_AGAIN_HOURS)).flatMap((s) => s.topics),
      sentToday: thread.sent.filter((s) => within(s.at, 24)).length,
      teamWroteAt: past.filter((m) => m.from === "staff").at(-1)?.sentAt ?? null,
      acknowledged: past.some((m) => m.holding && within(m.sentAt, 24)),
      paused: thread.pausedUntil !== null && Date.parse(thread.pausedUntil) > now,
    },
  };
}

/** Every question of a decision, once, as `topicKey`: "wifi", "amenities:iron", "hello". */
export function askedIn(decision: Pick<AutopilotDecision, "readings" | "parts">): string[] {
  return [
    ...new Set([
      ...decision.readings.flatMap((r) => (r.kind === "ask" ? [topicKey(r.topic, r.subject)] : [])),
      ...decision.parts.flatMap((p) => (p.topic === "hello" ? ["hello"] : [])),
    ]),
  ];
}

export interface Replayed {
  threadId: string;
  propertyId: string;
  /** The guest's last message of the burst. */
  messageId: string;
  at: string;
  messages: readonly string[];
  decision: AutopilotDecision;
  /** Who really answered, and after how many minutes; `null` when nobody did. */
  answer: { by: "team" | "autopilot"; minutes: number } | null;
  /** Nobody answered, and nobody said that it needs no answer. */
  waiting: boolean;
}

/**
 * What it would have done in a conversation, had it been switched on: every message since a
 * date, with the stay as it was on that day and the guide as it is now. Answers it would have
 * sent count as sent, so a question asked twice is not answered twice.
 */
export function replay(
  thread: AutopilotThread,
  property: AutopilotProperty,
  sinceIso: string,
  settings: AutopilotSettings,
  phrasesFor: (language: AutopilotLanguage) => AutopilotPhrases,
): Replayed[] {
  const out: Replayed[] = [];
  const happened: AutopilotMessage[] = [];
  const sent: Array<{ topics: string[]; at: string }> = [];
  for (const [i, m] of thread.messages.entries()) {
    happened.push(m);
    if (m.from !== "guest") continue;
    const next = thread.messages[i + 1];
    const more =
      next?.from === "guest" &&
      Date.parse(next.sentAt) - Date.parse(m.sentAt) < BURST_MINUTES * 60_000;
    if (more || m.sentAt < sinceIso) continue;
    const at = factsAt(
      { ...thread, messages: happened, sent, pausedUntil: null },
      property,
      m.sentAt,
    );
    if (!at) continue;
    const decision = decide(at.facts, settings, phrasesFor);
    const reply = thread.messages.slice(i + 1).find(isAnswer);
    out.push({
      threadId: thread.id,
      propertyId: thread.propertyId,
      messageId: at.messageId,
      at: m.sentAt,
      messages: at.facts.messages.map((x) => x.text),
      decision,
      answer: reply
        ? {
            by: reply.from === "staff" ? "team" : "autopilot",
            minutes: Math.round((Date.parse(reply.sentAt) - Date.parse(m.sentAt)) / 60_000),
          }
        : null,
      waiting: !reply && !(thread.closedAt && Date.parse(thread.closedAt) >= Date.parse(m.sentAt)),
    });
    if (!decision.send) continue;
    sent.push({ topics: askedIn(decision), at: m.sentAt });
    happened.push({
      id: `replay:${m.id}`,
      from: "automation",
      text: decision.draft ?? "",
      sentAt: m.sentAt,
      hasFiles: false,
      holding: false,
    });
  }
  return out;
}
