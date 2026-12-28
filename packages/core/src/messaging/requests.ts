import type { LiveFeedEvent } from "../connectivity/port.js";
import { Money } from "../shared/money.js";

type Request = Pick<LiveFeedEvent, "kind" | "insertedAt" | "details">;

/** Airbnb gives a host one day for an inquiry and for a request to book. */
const ANSWER_HOURS = 24;

/**
 * Until when an answer counts (spec 09 §9.2). Airbnb sends the hour with an inquiry. A request to
 * book comes without one and lapses 24 hours after it was made, however far away the stay is. A
 * change to a booking can be answered until the stay begins.
 */
export function answerBy(r: Request): string | null {
  if (r.details.respondBy) return r.details.respondBy;
  const asked = Date.parse(r.insertedAt);
  if (r.kind !== "alteration_request" && Number.isFinite(asked))
    return new Date(asked + ANSWER_HOURS * 3_600_000).toISOString();
  return r.details.checkIn ? `${r.details.checkIn}T23:59:59.000Z` : null;
}

/** What the host would receive, or null when the channel's words are not an amount. */
export function expectedPayout(d: LiveFeedEvent["details"]): Money | null {
  if (!d.payoutText || !d.currency) return null;
  try {
    // "21000.00" for a currency without cents
    return Money.parse(d.payoutText.replace(/\.0+$/, ""), d.currency);
  } catch {
    return null;
  }
}
