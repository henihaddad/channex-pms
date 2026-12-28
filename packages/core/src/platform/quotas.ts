import type { Quotas, UsageSnapshot, WorkKind } from "./types.js";

/** QUOTA-1: connectivity is exempt from every quota. Losing a booking to a quota would be indefensible. */
export const QUOTA_EXEMPT: ReadonlySet<WorkKind> = new Set<WorkKind>([
  "ari.push",
  "booking.ingest",
  "booking.ack",
  "webhook.ingest",
  "reconcile",
]);

/** A limit of the plan and where the customer stands against it. */
export interface QuotaMeter {
  what: "properties" | "rooms" | "users" | "apiRequests" | "webhooks" | "storage";
  used: number;
  limit: number;
}

export type QuotaDecision = {
  /** Every limit from 80 % on, for a page that says it in the reader's words. */
  meters: QuotaMeter[];
  warnings: string[];
} & ({ allow: true } | { allow: false; reason: string });

/** Warnings from 80 % of a limit; throttling only for non-critical work once a limit is exceeded. */
export function quotaCheck(quotas: Quotas, usage: UsageSnapshot, kind: WorkKind): QuotaDecision {
  const warnings: string[] = [];
  const exceeded: string[] = [];
  const meters: QuotaMeter[] = [];
  const check = (what: QuotaMeter["what"], name: string, limit: number | null, value: number) => {
    if (limit === null) return;
    if (value >= limit * 0.8) meters.push({ what, used: value, limit });
    if (value > limit) exceeded.push(`${name} ${String(value)}/${String(limit)}`);
    else if (value >= limit * 0.8) warnings.push(`${name} at ${String(value)}/${String(limit)}`);
  };
  check("properties", "properties", quotas.properties, usage.properties);
  check("rooms", "rooms", quotas.rooms, usage.rooms);
  check("users", "users", quotas.users, usage.users);
  check(
    "apiRequests",
    "api requests per minute",
    quotas.apiRequestsPerMinute,
    usage.apiRequestsLastMinute,
  );
  check("webhooks", "webhook endpoints", quotas.webhookEndpoints, usage.webhookEndpoints);
  check("storage", "storage MB", quotas.storageMb, usage.storageMb);
  if (QUOTA_EXEMPT.has(kind)) return { allow: true, warnings, meters };
  if (exceeded.length === 0) return { allow: true, warnings, meters };
  // api reads keep working under a property/room overage; only the request-rate limit throttles them
  if (kind === "api.read" && !exceeded.some((e) => e.startsWith("api requests")))
    return { allow: true, warnings, meters };
  return { allow: false, reason: `quota exceeded: ${exceeded.join(", ")}`, warnings, meters };
}
