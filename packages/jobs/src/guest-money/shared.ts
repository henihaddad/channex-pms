import { baseUrl, type Clock, type Crypto, type Id as IdT, type PaymentProvider } from "@pms/core";
import {
  DrizzleAuditWriter,
  DrizzleBookingEngineRepository,
  DrizzleGuestMoneyRepository,
  rawRows,
  sql,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";

export interface GuestMoneyDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  payments: PaymentProvider;
  /** Public base URL for the links in messages. */
  appUrl?: string | undefined;
}

export type MoneyProblem =
  | "not_found"
  /** No card processor, or none that can do this. */
  | "no_processor"
  | "no_card"
  /** More than the guest ever paid. */
  | "too_much"
  | "amount"
  | "reason"
  /** There is a deposit already, or it is no longer at that point. */
  | "deposit_state"
  /** The day from which the guest can leave the deposit has not come. */
  | "deposit_early"
  /** There is nothing to pay. */
  | "nothing_due"
  /** A channel that forbids asking its guests for money outside it. */
  | "not_allowed"
  /** The guest's data was erased: there is nobody to write to. */
  | "forgotten"
  /** The guest has no address we could write to. */
  | "no_way_to_write";

/** Something the person can put right; the screen says it in their language by `code`. */
export class GuestMoneyError extends Error {
  constructor(
    readonly code: MoneyProblem,
    message: string,
  ) {
    super(message);
    this.name = "GuestMoneyError";
  }
}

export const moneyRepo = (tx: Tx, orgId: string): DrizzleGuestMoneyRepository =>
  new DrizzleGuestMoneyRepository(tx, orgId);

export interface MoneyActor {
  type: "guest" | "system" | "user" | "service_account";
  id: string;
}
export const SYSTEM: MoneyActor = { type: "system", id: "payments" };

/** Money that moved is always in the activity log, whoever or whatever moved it. */
export async function auditMoney(
  deps: Pick<GuestMoneyDeps, "crypto" | "clock">,
  tx: Tx,
  orgId: string,
  actor: MoneyActor,
  action: string,
  bookingId: string,
  after: unknown,
): Promise<void> {
  await new DrizzleAuditWriter(tx, (s) => deps.crypto.sha256Hex(s)).append({
    orgId: orgId as IdT,
    actor,
    action,
    subject: { kind: "booking", id: bookingId },
    after,
    surface: actor.type === "system" ? "worker" : "guest_portal",
    occurredAt: deps.clock.now().toString(),
  });
}

/**
 * A fresh link to the guest's own page (spec 10 §10.6), good until a month after they leave. Each
 * message gets one of its own: only a hash is kept, so an old link cannot be read back.
 */
export async function guestLink(
  deps: Pick<GuestMoneyDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  stay: { bookingId: string; departure: string },
  to?: "pay",
): Promise<string> {
  const token = deps.crypto.randomToken(32);
  await new DrizzleBookingEngineRepository(tx, orgId, deps.crypto).createGuestSession(
    stay.bookingId,
    deps.crypto.sha256Hex(token),
    new Date(Date.parse(`${stay.departure}T00:00:00Z`) + 30 * 86_400_000).toISOString(),
  );
  const base = baseUrl(deps.appUrl ?? "");
  return `${base}/guest?token=${token}${to ? `&to=${to}` : ""}`;
}

export interface GuestContact {
  firstName: string;
  name: string;
  email: string | null;
  language: string | null;
}

export async function guestContact(
  deps: Pick<GuestMoneyDeps, "crypto">,
  tx: Tx,
  guestId: string | null,
): Promise<GuestContact> {
  const [g] = guestId
    ? await rawRows<{
        name: string;
        surname: string;
        email: string | null;
        language: string | null;
      }>(
        tx,
        sql`select name_enc as name, surname_enc as surname, email_enc as email, language from guest where id = ${guestId}`,
      )
    : [];
  if (!g) return { firstName: "", name: "", email: null, language: null };
  const [name, surname, email] = await Promise.all([
    deps.crypto.open(g.name),
    deps.crypto.open(g.surname),
    g.email ? deps.crypto.open(g.email) : null,
  ]);
  return {
    firstName: name.trim(),
    name: `${name} ${surname}`.trim(),
    email: email || null,
    language: g.language,
  };
}

/** The provider call, tried twice with the same key when the line breaks: never two charges. */
export async function twice<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    return fn();
  }
}

export const minutesSince = (iso: string, now: number): number => (now - Date.parse(iso)) / 60_000;
