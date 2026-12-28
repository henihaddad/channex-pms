/** What a notice from the channel manager is about, and with it what we do (docs: Webhook Collection). */
export type WebhookKind =
  "booking" | "request" | "message" | "review" | "ari" | "channel" | "sync" | "removal" | "other";

const EVENTS: Record<Exclude<WebhookKind, "other">, readonly string[]> = {
  booking: [
    "booking",
    "booking_new",
    "booking_modification",
    "booking_cancellation",
    "booking_unmapped_room",
    "booking_unmapped_rate",
    "non_acked_booking",
  ],
  /** Airbnb booking requests and their outcomes. */
  request: [
    "inquiry",
    "reservation_request",
    "alteration_request",
    "accepted_reservation",
    "declined_reservation",
  ],
  message: ["message", "message_thread_booking_assigned"],
  /** `updated_review`: guest feedback revealed, or our reply confirmed or refused. */
  review: ["review", "updated_review"],
  ari: ["ari"],
  /** The provider changed a connection's state. */
  channel: ["activate_channel", "deactivate_channel", "disconnect_channel", "disconnect_listing"],
  /** A channel could not take what it was sent, kept as an event for the health board. */
  sync: ["sync_error", "sync_warning", "rate_error"],
  /** Channex deletes inactive connections and channel-less properties; it warns 30/7/1 days ahead. */
  removal: ["channel_removal_warning", "property_removal_warning"],
};

const KIND_OF = new Map(
  Object.entries(EVENTS).flatMap(([kind, events]) =>
    events.map((event) => [event, kind as WebhookKind] as const),
  ),
);

export const webhookKind = (event: string): WebhookKind => KIND_OF.get(event) ?? "other";

/** Which record a notice is about; the first one there names it. */
const POINTERS = [
  "revision_id",
  "booking_revision_id",
  "id",
  "booking_id",
  "message_thread_id",
  "channel_event_id",
  "channel_id",
] as const;

/** Notices about a connection or a listing, whose text is the news: they never speak of a guest. */
const TELLS = new Set<WebhookKind>(["channel", "sync", "removal"]);
const NEWS = [
  "channel",
  "channel_name",
  "title",
  "property_name",
  "listing_id",
  "removal_date",
  "days_left",
  "error_type",
  "error",
  "message",
  "log_id",
] as const;

export interface WebhookNotice {
  event: string;
  kind: WebhookKind;
  /** Two deliveries of one notice have the same subject and time (HOOK-2). */
  subject: string;
  timestamp: string;
  /**
   * What is stored of it. A webhook makes us fetch and is never the truth itself (HOOK-3), so the
   * words of a guest, their name and their contact are not kept: only which record it was about.
   */
  kept: Record<string, unknown>;
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

function pick(from: Fields, names: readonly string[]): Record<string, string | number> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const v = from[name];
      return typeof v === "string" || typeof v === "number" ? [[name, v] as const] : [];
    }),
  );
}

/** Beyond this a body is not taken apart: only the name of its event is read. */
const MOST_BYTES = 256 * 1024;

/**
 * Reads a webhook's body into what we act on and what may stay on disk (spec 05 §5.5.2); null when it
 * is no notice at all. A body too large to take apart keeps the name of its event: that alone asks for
 * the pull, and the whole text tells it from the next one.
 */
export function readNotice(body: string, bytes: number): WebhookNotice | null {
  if (bytes > MOST_BYTES) {
    const event = /"event"\s*:\s*"([a-z_]+)"/.exec(body.slice(0, MOST_BYTES))?.[1] ?? "unknown";
    return {
      event,
      kind: webhookKind(event),
      subject: body,
      timestamp: "",
      kept: { event, truncated: true, bytes },
    };
  }
  const notice = parsed(body);
  if (!isFields(notice)) return null;
  const event = text(notice.event) || "unknown";
  const kind = webhookKind(event);
  const timestamp = text(notice.timestamp);
  const fields = isFields(notice.payload) ? notice.payload : {};
  const pointers = pick(fields, POINTERS);
  const [subject] = Object.values(pointers);
  return {
    event,
    kind,
    // an `ari` notice is a list without an id, an Airbnb request has its own deep inside
    subject: subject === undefined ? JSON.stringify(notice.payload ?? null) : String(subject),
    timestamp,
    kept: {
      event,
      timestamp,
      payload:
        // the list of nights stays until it has been held against ours
        kind === "ari"
          ? notice.payload
          : { ...pointers, ...(TELLS.has(kind) ? pick(fields, NEWS) : {}) },
    },
  };
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
