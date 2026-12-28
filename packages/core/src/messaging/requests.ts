import type { LiveFeedEvent, LiveFeedResolution } from "../connectivity/port.js";

/** How a request of an Airbnb guest ended; `resolved_elsewhere` when Airbnb's word says nothing. */
export type RequestOutcome =
  | "accepted"
  | "declined"
  | "preapproved"
  | "special_offer"
  | "cancelled"
  | "expired"
  | "resolved_elsewhere";

/** The outcome behind the word Airbnb uses, or behind the answer it repeats to us. */
export function requestOutcome(word: string | undefined): RequestOutcome {
  const w = (word ?? "").toLowerCase();
  if (w.includes("preapprov") || w.includes("pre_approv")) return "preapproved";
  if (w.includes("special")) return "special_offer";
  if (w.includes("accept") || w.includes("approve")) return "accepted";
  if (w.includes("decline") || w.includes("deny") || w.includes("reject")) return "declined";
  if (w.includes("cancel") || w.includes("withdraw")) return "cancelled";
  if (w.includes("expire") || w.includes("timeout") || w.includes("not_possible")) return "expired";
  return "resolved_elsewhere";
}

/** The outcome an answer of ours leads to when Airbnb takes it. */
export function outcomeOf(r: LiveFeedResolution): RequestOutcome {
  if (r.kind === "inquiry") return r.type === "preapproval" ? "preapproved" : "special_offer";
  if (r.kind === "reservation_request") return r.accept ? "accepted" : "declined";
  if (r.accept === "cancel") return "cancelled";
  return r.accept === "accept" ? "accepted" : "declined";
}

/** Airbnb waits a day for an answer to an inquiry or a request to book (docs: airbnb-api). */
const WAITS_MS = 24 * 3_600_000;

/** Channex writes some instants without a zone; they are in UTC. */
const utcMs = (text: string): number =>
  Date.parse(/(?:z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`);

/**
 * When Airbnb stops waiting: the moment it names, else a day after the guest asked. A change to a
 * stay carries no deadline; it is pointless once the stay has begun.
 */
export function requestDeadline(
  e: Pick<LiveFeedEvent, "kind" | "insertedAt" | "details">,
): string | null {
  if (e.details.respondBy) return e.details.respondBy;
  if (e.kind === "alteration_request")
    return e.details.checkIn ? `${e.details.checkIn}T23:59:59.000Z` : null;
  const asked = utcMs(e.insertedAt);
  return Number.isNaN(asked) ? null : new Date(asked + WAITS_MS).toISOString();
}
