import { LocalDate } from "../shared/local-date.js";
import { isWithin, localTime, type Hours } from "../shared/zone-time.js";
import type { AutomationRule } from "./types.js";

/**
 * The two automatic messages that go to somebody who writes (spec 09 §9.5): "we are asleep, you
 * will hear from us in the morning" in the hours a host chose, and "thank you for asking" to
 * somebody who has not booked.
 */

const MINUTE = 60_000;
/** Told three hours later that their message has arrived, a guest only wonders. */
export const ACKNOWLEDGE_WITHIN_MS = 180 * MINUTE;
/** Whoever wrote to this guest half an hour ago is not asleep. */
const STILL_UP_MS = 30 * MINUTE;

/** Somebody who wrote and has no answer yet. */
export interface WritingGuest {
  threadId: string;
  propertyId: string;
  provider: string;
  timezone: string;
  kind: "booking" | "inquiry";
  lastInboundAt: string;
  /** The last answer they had, from a person or from the guide. */
  lastOutboundAt: string | null;
  /** Minutes after which the place answers from its guide by itself; null when it does not. */
  autoAnswerMinutes: number | null;
}

/** The date a night belongs to: at three in the morning it is still yesterday's. */
function eveningOf(ms: number, hours: Hours, zone: string): string {
  const { date, time } = localTime(ms, zone);
  return hours.from > hours.to && time < hours.to
    ? LocalDate.parse(date).minusDays(1).toString()
    : date;
}

/**
 * What to tell this guest right now, and the occasion it is told once for (AUTO-4); null when it is
 * nothing, or not yet. The two never come together: a night's note already says when they will hear
 * from us.
 */
export function acknowledgement<R extends AutomationRule>(
  rules: readonly R[],
  guest: WritingGuest,
  nowMs: number,
): { rule: R; key: string } | null {
  const wroteMs = Date.parse(guest.lastInboundAt);
  if (nowMs - wroteMs > ACKNOWLEDGE_WITHIN_MS) return null;
  // the answer that comes by itself is better than word that one will come
  if (guest.autoAnswerMinutes !== null && nowMs < wroteMs + (guest.autoAnswerMinutes + 1) * MINUTE)
    return null;
  const theirs = rules.filter(
    (r) =>
      (!r.since || wroteMs >= Date.parse(r.since)) &&
      (!r.conditions?.providers?.length || r.conditions.providers.includes(guest.provider)) &&
      (!r.conditions?.propertyIds?.length || r.conditions.propertyIds.includes(guest.propertyId)),
  );
  for (const rule of theirs) {
    const hours = rule.quietHours;
    if (rule.trigger !== "message_outside_hours" || !hours) continue;
    if (!isWithin(wroteMs, hours, guest.timezone)) continue;
    // somebody is there again by now, or still is
    if (!isWithin(nowMs, hours, guest.timezone)) return null;
    if (guest.lastOutboundAt && nowMs - Date.parse(guest.lastOutboundAt) < STILL_UP_MS) return null;
    const evening = eveningOf(wroteMs, hours, guest.timezone);
    return { rule, key: [rule.id, guest.threadId, rule.trigger, evening].join(":") };
  }
  if (guest.kind !== "inquiry" || guest.lastOutboundAt !== null) return null;
  const rule = theirs.find((r) => r.trigger === "inquiry_received");
  return rule ? { rule, key: [rule.id, guest.threadId, rule.trigger].join(":") } : null;
}
