import {
  askedNow,
  attemptFor,
  baseUrl,
  channelKey,
  dayIn,
  type Id,
  linkFollowUp,
  lookAgainAt,
  type AskedNow,
  type Clock,
  type Crypto,
  type PaymentIntent,
  type PaymentProvider,
  type PaymentRequestKind,
} from "@pms/core";
import {
  asSystem,
  attemptsToCheck,
  DrizzleAuditWriter,
  DrizzleBillingRepository,
  DrizzleMessagingRepository,
  DrizzlePaymentRequestRepository,
  DrizzlePaymentRuleRepository,
  enqueueOutbox,
  linksToFollowUp,
  withoutTenant,
  type Db,
  type PaymentAttemptRow,
  type PaymentRequestRow,
  type StayMoney,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { systemRunner, type TxRunner } from "./channels.js";
import { oneByOne } from "./each-org.js";
import { guestMoney } from "./guest-format.js";
import { refreshInstalments } from "./instalments.js";
import { notifyTeam } from "./notifications.js";
import { paymentMessage, receiptMessage } from "./payment-text.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";

/**
 * Payment links (spec 10 §10.4c): a guest pays a balance, an instalment or something of its own by
 * a link that always knows what is open. The payment service is never called inside a tenant
 * transaction, and money that came in is written down once, whatever happened to the page.
 */
export interface PaymentLinkDeps {
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  payments: PaymentProvider;
  /** Public base URL. */
  appUrl?: string;
}

export type PaymentLinkProblem =
  | "not_found"
  /** Airbnb wants money for a stay asked for in its Resolution Center. */
  | "airbnb"
  /** No payment service is connected. */
  | "no_payments"
  | "nothing_due"
  | "too_much"
  | "amount"
  /** A charge that goes on the bill needs a name. */
  | "label"
  /** A direct guest who left no email address. */
  | "no_address"
  | "paid"
  | "card"
  | "too_many"
  /** Another card is being charged for the same link right now. */
  | "busy";

export class PaymentLinkError extends Error {
  constructor(
    readonly code: PaymentLinkProblem,
    message: string,
  ) {
    super(message);
    this.name = "PaymentLinkError";
  }
}

const repoOf = (deps: Pick<PaymentLinkDeps, "crypto">, tx: Tx, orgId: string) =>
  new DrizzlePaymentRequestRepository(tx, orgId, deps.crypto);
const nowOf = (deps: Pick<PaymentLinkDeps, "clock">): string => deps.clock.now().toString();

/** Why no link can ask this guest for money, whatever they owe. */
export function noLinkFor(
  deps: WhichService,
  channel: string | null,
): "airbnb" | "no_payments" | null {
  if (channel !== null && channelKey(channel) === "airbnb") return "airbnb";
  return deps.payments.kind === "unconfigured" ? "no_payments" : null;
}

export interface AskInput {
  bookingId: string;
  kind: PaymentRequestKind;
  /** For a `part`: how much. */
  amountMinor?: number | null;
  /** What it is for, in the host's words. */
  label?: string | null;
  /** It is not on the bill yet: puts it there first. */
  addToBill?: boolean;
  /** The instalment it collects. */
  scheduleId?: string | null;
  remind?: boolean;
  userId?: string | null;
}

/** Asking writes a link and calls nobody, so knowing which service there is will do. */
type AskDeps = Pick<PaymentLinkDeps, "clock" | "crypto"> & WhichService;
type WhichService = { payments: Pick<PaymentProvider, "kind"> };

/** Whether a guest can be asked for this, before anything is written; throws what is wrong. */
export function checkAsk(
  deps: WhichService,
  stay: StayMoney,
  i: Pick<AskInput, "kind" | "amountMinor" | "label" | "addToBill">,
): void {
  const no = noLinkFor(deps, stay.channel);
  if (no) throw new PaymentLinkError(no, "This guest cannot be asked for money by a link");
  if (i.kind === "balance") {
    if (stay.openMinor <= 0) throw new PaymentLinkError("nothing_due", "Nothing is open");
    return;
  }
  const amountMinor = i.amountMinor ?? 0;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    throw new PaymentLinkError("amount", "Name an amount above zero");
  if (i.addToBill) {
    if (!i.label?.trim()) throw new PaymentLinkError("label", "Say what it is for");
  } else if (amountMinor > stay.openMinor)
    throw new PaymentLinkError(
      stay.openMinor <= 0 ? "nothing_due" : "too_much",
      `At most ${String(Math.max(0, stay.openMinor))} is open`,
    );
}

/** Makes a link that asks for money, or gives back the one that asks for the same already. */
export async function askForPayment(
  deps: AskDeps,
  tx: Tx,
  orgId: string,
  i: AskInput,
): Promise<string> {
  const repo = repoOf(deps, tx, orgId);
  const stay = await repo.stay(i.bookingId);
  if (!stay) throw new PaymentLinkError("not_found", "Booking not found");
  checkAsk(deps, stay, i);
  const label = i.label?.trim() || null;
  const base = {
    bookingId: i.bookingId,
    propertyId: stay.propertyId,
    currency: stay.currency,
    remind: i.remind !== false,
    createdBy: i.userId ?? null,
    createdAt: nowOf(deps),
  };
  if (i.kind === "balance") {
    const open = await repo.current({ bookingId: i.bookingId });
    // the last person who asked decides about the reminder, and is told when it is paid
    if (open && i.userId)
      await repo.update(open, { remind: base.remind, createdBy: base.createdBy });
    return (
      open ?? repo.create({ ...base, kind: "balance", label, amountMinor: null, scheduleId: null })
    );
  }
  const amountMinor = i.amountMinor!;
  if (i.addToBill) {
    const billing = new DrizzleBillingRepository(tx, orgId);
    await billing.addLine(
      await billing.ensureFolio(i.bookingId),
      {
        kind: "extra",
        description: label!,
        date: deps.clock.today(stay.timezone).toString(),
        amountMinor,
      },
      i.userId ?? undefined,
    );
  }
  const scheduleId = i.scheduleId ?? null;
  return (
    (scheduleId ? await repo.current({ scheduleId }) : null) ??
    repo.create({ ...base, kind: "part", label, amountMinor, scheduleId })
  );
}

/** The address of a link, for a message, a button or the clipboard. */
export async function paymentUrl(
  deps: Pick<PaymentLinkDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  requestId: string,
): Promise<string | null> {
  const token = await repoOf(deps, tx, orgId).token(requestId);
  return token ? `${baseUrl(deps.appUrl ?? "")}/pay/${token}` : null;
}

/**
 * `{{stay.pay}}`: the link for everything that is open, inside a message of the host's own. Null
 * when nothing is open, or this guest cannot be asked by a link. The host's message is the
 * reminder, so the link sends none by itself. A `sample` only shows what the address looks like.
 */
export async function balanceLink(
  deps: AskDeps & Pick<PaymentLinkDeps, "appUrl">,
  tx: Tx,
  orgId: string,
  bookingId: string,
  sample = false,
): Promise<string | null> {
  try {
    if (sample) {
      const stay = await repoOf(deps, tx, orgId).stay(bookingId);
      if (!stay) return null;
      checkAsk(deps, stay, { kind: "balance" });
      return `${baseUrl(deps.appUrl ?? "")}/pay/…`;
    }
    const id = await askForPayment(deps, tx, orgId, { bookingId, kind: "balance", remind: false });
    return await paymentUrl(deps, tx, orgId, id);
  } catch (e) {
    if (e instanceof PaymentLinkError) return null;
    throw e;
  }
}

/** A message that went out with a payment link in it was a way of sending the link. */
export async function linksSentIn(
  deps: Pick<PaymentLinkDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  body: string,
): Promise<void> {
  const tokens = [...body.matchAll(/\/pay\/([\w-]{16,128})/g)].map((m) => m[1]!);
  if (tokens.length > 0)
    await repoOf(deps, tx, orgId).markSent(
      tokens.map((t) => deps.crypto.sha256Hex(t)),
      nowOf(deps),
    );
}

/** What a link asks for now, with the stay it belongs to. */
async function readLink(
  deps: Pick<PaymentLinkDeps, "crypto" | "clock">,
  tx: Tx,
  orgId: string,
  requestId: string,
  lock = false,
): Promise<{ request: PaymentRequestRow; stay: StayMoney; asked: AskedNow } | null> {
  const repo = repoOf(deps, tx, orgId);
  const first = await repo.get(requestId, lock);
  if (!first) return null;
  // an instalment follows the bill, so it is worked out again before anybody pays it
  if (first.scheduleId && first.state === "open")
    await refreshInstalments(deps, tx, orgId, first.bookingId);
  const request = (await repo.get(requestId))!;
  const stay = await repo.stay(request.bookingId);
  return stay ? { request, stay, asked: askedNow(request, stay.openMinor) } : null;
}

// ---- writing to the guest ------------------------------------------------------------------------

/** The words a link is sent with, in the guest's language: also what the host sees beforehand. */
export function linkText(
  stay: StayMoney,
  i: {
    what: "ask" | "instalment" | "remind";
    label: string | null;
    amountMinor: number;
    link: string;
    note?: string | null;
  },
): string {
  return paymentMessage(guestLanguageOf(stay.guestLanguage), {
    ...i,
    firstName: stay.guestFirstName,
    property: stay.property,
    arrival: stay.arrival,
    departure: stay.departure,
    cancelled: stay.cancelled,
    currency: stay.currency,
  });
}

/**
 * Sends a link in the conversation of the booking. Null when there is no way to write to the
 * guest, or nothing to pay any more.
 */
export async function sendPaymentLink(
  deps: PaymentLinkDeps,
  tx: Tx,
  orgId: string,
  requestId: string,
  how: {
    what: "ask" | "instalment" | "remind";
    note?: string | null;
    userId?: string | null;
  },
): Promise<{ threadId: string; text: string } | null> {
  const link = await readLink(deps, tx, orgId, requestId);
  if (link?.asked.state !== "open") return null;
  const { stay, request, asked } = link;
  const url = await paymentUrl(deps, tx, orgId, requestId);
  if (!url || !canWriteTo(stay)) return null;
  const text = linkText(stay, {
    what: how.what,
    label: request.label,
    amountMinor: asked.amountMinor,
    link: url,
    note: how.note?.trim() || null,
  });
  const threadId = await writeTo(deps, tx, orgId, stay.bookingId, text, how.userId ?? null);
  if (!threadId) return null;
  const now = nowOf(deps);
  await repoOf(deps, tx, orgId).update(requestId, {
    ...(request.sentAt === null ? { sentAt: now } : {}),
    ...(how.what === "remind" ? { remindedAt: now } : {}),
  });
  return { threadId, text };
}

/** A channel carries its own messages; a direct guest needs an address. */
export const canWriteTo = (stay: Pick<StayMoney, "channel" | "hasEmail">): boolean =>
  (stay.channel !== null && channelKey(stay.channel) !== "direct") || stay.hasEmail;

async function writeTo(
  deps: PaymentLinkDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  body: string,
  userId: string | null,
): Promise<string | null> {
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const threadId = await messaging.threadOf(bookingId);
  if (!threadId) return null;
  const now = nowOf(deps);
  const id = await messaging.queueGuestMessage(threadId, {
    authorType: userId ? "staff" : "automation",
    authorId: userId,
    body,
    sentAt: now,
    // it asks or thanks; a question of the guest in the same conversation still waits
    holding: userId === null,
  });
  await enqueueOutbox(tx, {
    type: "message.deliver",
    orgId: orgId as Id,
    aggregate: { kind: "message", id: id as Id },
    payload: { messageId: id },
    occurredAt: now,
    dedupeKey: `message.deliver:${id}`,
  });
  return threadId;
}

// ---- the page behind the link --------------------------------------------------------------------

export interface PayView {
  requestId: string;
  bookingId: string;
  property: { id: string; title: string };
  arrival: string;
  departure: string;
  cancelled: boolean;
  label: string | null;
  asked: AskedNow;
  currency: string;
  /** The whole bill, what was paid of it, and what is open. */
  totalMinor: number;
  paidSoFarMinor: number;
  openMinor: number;
  /** The day this link was paid, on the listing's calendar, and how much came. */
  paidOn: string | null;
  paidMinor: number | null;
}

export async function payView(
  deps: Pick<PaymentLinkDeps, "crypto" | "clock">,
  tx: Tx,
  orgId: string,
  requestId: string,
): Promise<PayView | null> {
  const link = await readLink(deps, tx, orgId, requestId);
  if (!link) return null;
  const { request: r, stay, asked } = link;
  return {
    requestId: r.id,
    bookingId: r.bookingId,
    property: { id: stay.propertyId, title: stay.property },
    arrival: stay.arrival,
    departure: stay.departure,
    cancelled: stay.cancelled,
    label: r.label,
    asked,
    currency: r.currency,
    totalMinor: stay.openMinor + stay.paidMinor,
    paidSoFarMinor: stay.paidMinor,
    openMinor: Math.max(0, stay.openMinor),
    paidOn: r.paidAt && dayIn(r.paidAt, stay.timezone),
    paidMinor: r.paidMinor,
  };
}

/** Somebody looked at the page of a link for the first time. */
export async function linkOpened(
  deps: Pick<PaymentLinkDeps, "crypto" | "clock">,
  tx: Tx,
  orgId: string,
  requestId: string,
): Promise<void> {
  const repo = repoOf(deps, tx, orgId);
  if ((await repo.get(requestId))?.seenAt === null)
    await repo.update(requestId, { seenAt: nowOf(deps) });
}

export type PayOutcome =
  | { state: "paid"; amountMinor: number }
  | { state: "requires_action"; nextAction: string }
  | { state: "declined"; reason: string }
  /** There is nothing to pay any more: it was settled, or the host took the link back. */
  | { state: "gone" };

/** Tries of one link in a day: enough for a person with a stubborn card, too few to test stolen ones. */
const TRIES_A_DAY = 10;
/** How long a try whose answer is still out keeps another card from paying the same link. */
const UNDER_WAY_MS = 60_000;

/** Somebody pays a link, or comes back from the page of the payment service. */
export async function payRequest(
  deps: PaymentLinkDeps,
  orgId: string,
  i: {
    requestId: string;
    /** From the provider's hosted field, never a card number; null on a hosted checkout. */
    paymentMethodToken: string | null;
    /** Where a hosted checkout brings the guest back to. */
    returnUrl: string;
  },
  run: TxRunner,
): Promise<PayOutcome> {
  const begun = await run(async (tx) => {
    const link = await readLink(deps, tx, orgId, i.requestId);
    if (!link) throw new PaymentLinkError("not_found", "This link is not valid");
    return { ...link, attempts: await repoOf(deps, tx, orgId).attempts(i.requestId) };
  });
  if (begun.request.state === "paid")
    return { state: "paid", amountMinor: begun.request.paidMinor ?? 0 };
  const redirect = deps.payments.checkout === "redirect";
  const token = i.paymentMethodToken?.trim() || null;
  /** Nothing is open: another tab paid while this one looked, or the host took the link back. */
  const nothingOpen = async (): Promise<PayOutcome> => {
    const now = await run((tx) => repoOf(deps, tx, orgId).get(i.requestId));
    return now?.state === "paid"
      ? { state: "paid", amountMinor: now.paidMinor ?? 0 }
      : { state: "gone" };
  };

  // what was begun earlier may have been paid meanwhile, on another tab or a hosted page
  for (const a of begun.attempts.filter((x) => x.state === "open" && x.intentId)) {
    const intent = await deps.payments.confirmIntent(a.intentId!);
    const state = await run((tx) => recordAttempt(deps, tx, orgId, a, intent));
    if (state === "paid") return { state: "paid", amountMinor: a.amountMinor };
    const same = begun.asked.state === "open" && begun.asked.amountMinor === a.amountMinor;
    if (intent.status === "requires_action" && same && (redirect || token === null))
      return { state: "requires_action", nextAction: intent.nextAction ?? "" };
    if (intent.status === "failed" && token === null)
      return { state: "declined", reason: intent.failureReason ?? "Payment was not accepted" };
  }

  if (begun.asked.state !== "open") return nothingOpen();
  if (!redirect && !token) throw new PaymentLinkError("card", "A payment method is required");
  const method = token ? deps.crypto.sha256Hex(token).slice(0, 32) : "";
  const attempt = await run((tx) => beginAttempt(deps, tx, orgId, i.requestId, method));
  if (!attempt) return nothingOpen();
  const intent = await deps.payments.createIntent({
    amountMinor: attempt.amountMinor,
    currency: attempt.currency,
    paymentMethodToken: token ?? "",
    capture: "automatic",
    ...(redirect ? { returnUrl: i.returnUrl } : {}),
    description: `${begun.stay.property}, ${begun.stay.arrival} → ${begun.stay.departure}`,
    // the same card for the same sum is the same payment, however often it is pressed
    idempotencyKey: `request:${i.requestId}:${String(attempt.number)}`,
    metadata: { payment_request_id: i.requestId, booking_id: begun.request.bookingId },
  });
  const state = await run((tx) => recordAttempt(deps, tx, orgId, attempt, intent));
  if (state === "paid") return { state: "paid", amountMinor: attempt.amountMinor };
  return state === "failed"
    ? { state: "declined", reason: intent.failureReason ?? "Payment was not accepted" }
    : { state: "requires_action", nextAction: intent.nextAction ?? "" };
}

/** The try that this click belongs to, for what is open at this very moment. */
async function beginAttempt(
  deps: PaymentLinkDeps,
  tx: Tx,
  orgId: string,
  requestId: string,
  method: string,
): Promise<PaymentAttemptRow | null> {
  const link = await readLink(deps, tx, orgId, requestId, true);
  if (link?.asked.state !== "open") return null;
  const repo = repoOf(deps, tx, orgId);
  const attempts = await repo.attempts(requestId);
  const { amountMinor } = link.asked;
  const { number, begun } = attemptFor(attempts, { amountMinor, method });
  const going = attempts.find((a) => a.number === number);
  if (begun && going) return going;
  const now = deps.clock.now().epochMilliseconds;
  const age = (a: PaymentAttemptRow) => now - Date.parse(a.startedAt);
  if (attempts.some((a) => a.state === "open" && a.intentId === null && age(a) < UNDER_WAY_MS))
    throw new PaymentLinkError("busy", "Another payment of this link is under way");
  if (attempts.filter((a) => age(a) < 86_400_000).length >= TRIES_A_DAY)
    throw new PaymentLinkError("too_many", "This link was tried too often today");
  const row = {
    requestId,
    number,
    amountMinor,
    currency: link.request.currency,
    method,
    startedAt: nowOf(deps),
  };
  const id = await repo.begin({ ...row, checkAt: new Date(lookAgainAt(now, now)!).toISOString() });
  return { ...row, id, state: "open", intentId: null };
}

/** Writes down what the payment service said about a try. Saying it twice changes nothing. */
async function recordAttempt(
  deps: PaymentLinkDeps,
  tx: Tx,
  orgId: string,
  attempt: PaymentAttemptRow,
  intent: PaymentIntent,
): Promise<"open" | "paid" | "failed"> {
  const repo = repoOf(deps, tx, orgId);
  const request = await repo.get(attempt.requestId, true);
  const now = (await repo.attempts(attempt.requestId)).find((a) => a.id === attempt.id);
  if (!request || !now) throw new PaymentLinkError("not_found", "This payment is not known");
  if (now.state === "paid") return "paid";
  if (intent.status === "failed") {
    await repo.updateAttempt(attempt.id, {
      state: "failed",
      intentId: intent.intentId,
      reason: intent.failureReason ?? null,
      checkAt: null,
    });
    return "failed";
  }
  if (intent.status === "requires_action") {
    const at = lookAgainAt(Date.parse(now.startedAt), deps.clock.now().epochMilliseconds);
    await repo.updateAttempt(attempt.id, {
      intentId: intent.intentId,
      checkAt: at === null ? null : new Date(at).toISOString(),
    });
    return "open";
  }
  await settle(deps, tx, orgId, request, now, intent.intentId);
  return "paid";
}

/** The money is here: on the bill, on the link, on the instalment, and everybody is told. */
async function settle(
  deps: PaymentLinkDeps,
  tx: Tx,
  orgId: string,
  request: PaymentRequestRow,
  attempt: PaymentAttemptRow,
  providerRef: string,
): Promise<void> {
  const repo = repoOf(deps, tx, orgId);
  const billing = new DrizzleBillingRepository(tx, orgId);
  const at = nowOf(deps);
  const paymentId = await billing.addPayment(await billing.ensureFolio(request.bookingId), {
    method: "card",
    amountMinor: attempt.amountMinor,
    providerRef,
  });
  await repo.updateAttempt(attempt.id, {
    state: "paid",
    intentId: providerRef,
    checkAt: null,
    paymentId,
  });
  // paid through an older page after it was paid already, or taken back: the money still counts,
  // and the reservation then says that the guest has paid too much
  if (request.state !== "paid")
    await repo.update(request.id, {
      state: "paid",
      paidAt: at,
      paidMinor: attempt.amountMinor,
    });
  if (request.scheduleId)
    await new DrizzlePaymentRuleRepository(tx, orgId).settleInstalment(request.scheduleId, {
      state: "paid",
      paymentId,
    });
  await new DrizzleAuditWriter(tx, (s) => deps.crypto.sha256Hex(s)).append({
    orgId: orgId as never,
    actor: { type: "guest", id: request.bookingId },
    action: "payment:capture",
    subject: { kind: "booking", id: request.bookingId },
    after: { amountMinor: attempt.amountMinor, paymentRequestId: request.id, paymentId },
    surface: "booking_engine",
    occurredAt: at,
  });
  const stay = await repo.stay(request.bookingId);
  if (!stay) return;
  if (canWriteTo(stay))
    await writeTo(
      deps,
      tx,
      orgId,
      request.bookingId,
      receiptMessage(guestLanguageOf(stay.guestLanguage), {
        firstName: stay.guestFirstName,
        property: stay.property,
        cancelled: stay.cancelled,
        currency: stay.currency,
        paidMinor: attempt.amountMinor,
        leftMinor: stay.openMinor,
      }),
      null,
    );
  // whoever asked is waiting for it; what a rule collected is on the reservation
  if (request.createdBy)
    await notifyTeam(tx, orgId, at, {
      kind: "payment_received",
      to: request.createdBy,
      ...moneyNotice(stay, attempt.amountMinor),
      dedupeKey: attempt.id,
    });
}

/** The values that every notice about a guest's money carries: no name, no address. */
export function moneyNotice(stay: StayMoney, minor: number) {
  const amount = (language: "en" | "fr" | "ar") => guestMoney(language, minor, stay.currency);
  return {
    propertyId: stay.propertyId,
    params: {
      amount: amount("en"),
      amount_fr: amount("fr"),
      amount_ar: amount("ar"),
      reference: stay.reference,
      from: stay.arrival,
      to: stay.departure,
    },
    path: `/reservations/${stay.bookingId}#money`,
  };
}

/** The host takes a link back. One that was paid meanwhile stays paid. */
export async function withdrawPaymentLink(
  deps: Pick<PaymentLinkDeps, "crypto">,
  tx: Tx,
  orgId: string,
  requestId: string,
): Promise<void> {
  const repo = repoOf(deps, tx, orgId);
  const r = await repo.get(requestId, true);
  if (!r) throw new PaymentLinkError("not_found", "Payment link not found");
  if (r.state === "paid") throw new PaymentLinkError("paid", "This link is already paid");
  await repo.update(requestId, { state: "withdrawn" });
  // an instalment that is not asked for goes into the ones that follow, not out again tomorrow
  if (r.scheduleId)
    await new DrizzlePaymentRuleRepository(tx, orgId).settleInstalment(r.scheduleId, {
      state: "cancelled",
    });
}

// ---- jobs ----------------------------------------------------------------------------------------

export interface PaymentJobDeps extends PaymentLinkDeps {
  db: Db;
}

/**
 * payments.check: asks the service about payments that somebody began and did not come back from
 * (spec 10 §10.4c). A guest who paid on a hosted page and closed it has paid all the same.
 */
export async function checkPaymentAttempts(deps: PaymentJobDeps): Promise<{ paid: number }> {
  const waiting = await withoutTenant(deps.db, (tx) => attemptsToCheck(tx, nowOf(deps)));
  let paid = 0;
  for (const w of waiting) {
    const run = systemRunner(deps.db, w.orgId);
    try {
      const open = (await run((tx) => repoOf(deps, tx, w.orgId).attempts(w.requestId))).filter(
        (a) => a.state === "open" && a.intentId,
      );
      for (const a of open) {
        const intent = await deps.payments.confirmIntent(a.intentId!);
        if ((await run((tx) => recordAttempt(deps, tx, w.orgId, a, intent))) === "paid") paid++;
      }
    } catch (e) {
      deps.log.warn(
        { requestId: w.requestId, err: e instanceof Error ? e.message : String(e) },
        "payments.check.error",
      );
    }
  }
  return { paid };
}

/** Whether it is a time of day at the listing to write to a guest. */
export const daytime = (clock: Clock, timezone: string): boolean => {
  const { hour } = clock.now().toZonedDateTimeISO(timezone);
  return hour >= 9 && hour < 20;
};

/** One reminder for a link that was not paid, and then a person of the team hears of it. */
export async function followUpPaymentLinks(
  deps: PaymentJobDeps,
): Promise<{ reminded: number; told: number }> {
  const since = new Date(deps.clock.now().epochMilliseconds - 12 * 3_600_000).toISOString();
  const links = (await withoutTenant(deps.db, (tx) => linksToFollowUp(tx, since))).filter((l) =>
    daytime(deps.clock, l.timezone),
  );
  const followUp = (l: (typeof links)[number]) =>
    asSystem(deps.db, l.orgId, async (tx) => {
      const link = await readLink(deps, tx, l.orgId, l.requestId, true);
      if (link?.asked.state !== "open") return null;
      const { request: r, stay, asked } = link;
      const day = (iso: string | null): string | null =>
        iso === null ? null : dayIn(iso, stay.timezone);
      const next = linkFollowUp(
        {
          sentOn: day(r.sentAt)!,
          remindedOn: day(r.remindedAt),
          toldOn: day(r.toldAt),
          remind: r.remind,
        },
        { arrival: stay.arrival, today: deps.clock.today(stay.timezone).toString() },
      );
      if (next === "remind")
        return (await sendPaymentLink(deps, tx, l.orgId, r.id, { what: "remind" })) && next;
      if (next === "tell_team") {
        await repoOf(deps, tx, l.orgId).update(r.id, { toldAt: nowOf(deps) });
        await notifyTeam(tx, l.orgId, nowOf(deps), {
          kind: "payment_unpaid",
          to: r.createdBy,
          ...moneyNotice(stay, asked.amountMinor),
          dedupeKey: r.id,
        });
      }
      return next;
    });
  const steps = await oneByOne(links, followUp, (l, err) => {
    deps.log.error({ orgId: l.orgId, requestId: l.requestId, err }, "payments.follow_up.failed");
  });
  return {
    reminded: steps.filter((s) => s === "remind").length,
    told: steps.filter((s) => s === "tell_team").length,
  };
}
