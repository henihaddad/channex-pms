import {
  localToInstant,
  planDeposit,
  stayMoney,
  type PaymentIntent,
  type PaymentMethod,
  type PaymentProvider,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  rawRows,
  sql,
  withoutTenant,
  type AttemptRow,
  type StayFacts,
  type Tx,
} from "@pms/db";
import { systemRunner, type TxRunner } from "../channels.js";
import { paymentsFor } from "../sample/sandbox.js";
import {
  auditMoney,
  guestContact,
  GuestMoneyError,
  minutesSince,
  moneyRepo,
  SYSTEM,
  twice,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./shared.js";

export type PayResult =
  | { state: "paid"; attemptId: string; amountMinor: number; currency: string }
  /** The guest goes on somewhere else: a check by their bank, or the processor's own page. */
  | { state: "action"; attemptId: string; nextAction: string }
  | { state: "declined"; reason: string }
  /** We asked and never heard. Nobody should pay again until we know; that takes a minute. */
  | { state: "waiting"; attemptId: string }
  /** Somebody paid it in the meantime. */
  | { state: "nothing" };

export interface PayRequest {
  bookingId: string;
  /** The stay, or its damage deposit. */
  purpose: "stay" | "deposit";
  /** Everything that is still open, not only what is due now. */
  all?: boolean;
  /** From the processor's card field; empty when it has a page of its own. */
  token: string;
  /** The guest's own yes to keeping the card for the rest of what they owe. */
  keepCard?: boolean;
  /** Where the processor's page sends the guest back to; the try's id is added to it. */
  returnUrl: string;
}

/** A try without an answer is on its way for this long; after that we look for it ourselves. */
const ANSWER_MINUTES = 2;
/** Nobody finishes a check by their bank after two days; a page of the processor's own stays open longer. */
const giveUpMinutes = (provider: PaymentProvider): number =>
  (provider.checkout === "redirect" ? 7 * 24 : 48) * 60;

const actorOf = (a: Pick<AttemptRow, "source" | "createdBy" | "bookingId">): MoneyActor =>
  a.source === "guest"
    ? { type: "guest", id: a.bookingId }
    : a.source === "staff" && a.createdBy
      ? { type: "user", id: a.createdBy }
      : SYSTEM;

/**
 * Write down what became of a try, exactly once however many of us ask (the guest coming back, the
 * sweep, a second tab). The booking is locked first, as everywhere, then the try.
 */
export async function settleAttempt(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  attemptId: string,
  intent: PaymentIntent,
  provider: PaymentProvider,
): Promise<PayResult> {
  const repo = moneyRepo(tx, orgId);
  const nowIso = deps.clock.now().toString();
  const before = await repo.attempt(attemptId);
  if (!before) return { state: "nothing" };
  const stay = await repo.facts(before.bookingId, nowIso, true);
  const a = await repo.attempt(attemptId, true);
  if (!stay || !a) return { state: "nothing" };
  const cameIn = intent.status === "succeeded" || intent.status === "requires_capture";
  // money that comes in for a try we had given up on is money all the same
  if (a.state !== "open" && !(a.state === "dropped" && cameIn)) return answerFor(a);

  if (intent.status === "requires_action") {
    const nextAction = intent.nextAction ?? a.nextAction;
    await repo.updateAttempt(a.id, {
      ...(intent.intentId ? { intentRef: intent.intentId } : {}),
      // a page to go back to is worth keeping; the secret of a check by the bank is not ours to keep
      nextAction: provider.checkout === "redirect" ? nextAction : null,
    });
    return nextAction
      ? { state: "action", attemptId: a.id, nextAction }
      : { state: "waiting", attemptId: a.id };
  }

  if (intent.status === "failed") {
    const reason = intent.failureReason ?? "declined";
    // on the processor's own page the guest can try another card, so a refusal there is not the end
    const mayStillPay =
      provider.checkout === "redirect" &&
      Boolean(a.intentRef ?? intent.intentId) &&
      minutesSince(a.createdAt, Date.parse(nowIso)) < giveUpMinutes(provider);
    await repo.updateAttempt(a.id, {
      failure: reason.slice(0, 300),
      ...(intent.intentId ? { intentRef: intent.intentId } : {}),
      ...(mayStillPay ? {} : { state: "failed", nextAction: null, settledAt: nowIso }),
    });
    return { state: "declined", reason };
  }

  // paid, or blocked on the card for a deposit
  const actor = actorOf(a);
  if (a.keepCard && intent.kept)
    await repo.keepCard(a.bookingId, provider.kind, intent.kept, nowIso);
  let paymentId: string | undefined;
  if (a.purpose === "deposit") await depositLeft(deps, tx, orgId, stay, a, intent, nowIso);
  else {
    const billing = new DrizzleBillingRepository(tx, orgId);
    paymentId = await billing.addPayment(
      await billing.ensureFolio(a.bookingId),
      {
        method: "card",
        amountMinor: a.amountMinor,
        state: "captured",
        providerRef: intent.intentId,
        receivedAt: nowIso,
      },
      a.createdBy ?? undefined,
    );
  }
  await repo.updateAttempt(a.id, {
    state: "paid",
    intentRef: intent.intentId,
    nextAction: null,
    failure: null,
    settledAt: nowIso,
    ...(paymentId ? { paymentId } : {}),
  });
  await repo.refreshAgreement(a.bookingId, nowIso);
  await auditMoney(
    deps,
    tx,
    orgId,
    actor,
    a.purpose === "deposit" ? "deposit:take" : "payment:capture",
    a.bookingId,
    { amountMinor: a.amountMinor, currency: a.currency, source: a.source },
  );
  return { state: "paid", attemptId: a.id, amountMinor: a.amountMinor, currency: a.currency };
}

const answerFor = (a: AttemptRow): PayResult =>
  a.state === "paid"
    ? { state: "paid", attemptId: a.id, amountMinor: a.amountMinor, currency: a.currency }
    : a.state === "failed"
      ? { state: "declined", reason: a.failure ?? "declined" }
      : { state: "nothing" };

/** The guest has left the deposit: whether the card is blocked or charged, the processor says. */
async function depositLeft(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  stay: StayFacts,
  a: AttemptRow,
  intent: PaymentIntent,
  nowIso: string,
): Promise<void> {
  const repo = moneyRepo(tx, orgId);
  const d = await repo.depositById(a.depositId!, true);
  if (!d) return;
  const plan = planDeposit({
    terms: d,
    arrival: stay.arrival,
    departure: stay.departure,
    today: stay.today,
    canHold: intent.status === "requires_capture",
  });
  const wanted = d.state === "asked";
  if (!wanted)
    deps.log.warn({ depositId: d.id, state: d.state }, "deposit.left_after_all: goes back today");
  await repo.updateDeposit(d.id, {
    state: "held",
    amountMinor: a.amountMinor,
    how: intent.status === "requires_capture" ? "hold" : "charge",
    providerRef: intent.intentId,
    heldAt: nowIso,
    // one that nobody wants any more goes straight back: the job takes it from here
    returnOn: wanted ? plan.returnOn : stay.today,
    lastError: null,
  });
}

/** What became of an earlier try, asked of the processor and written down. */
async function lookAgain(
  deps: GuestMoneyDeps,
  orgId: string,
  a: AttemptRow,
  provider: PaymentProvider,
  run: TxRunner,
): Promise<PayResult> {
  let intent: PaymentIntent | null;
  if (a.intentRef) intent = await provider.read(a.intentRef);
  else {
    intent = provider.find ? await provider.find(a.id, a.createdAt) : null;
    const age = minutesSince(a.createdAt, deps.clock.now().epochMilliseconds);
    if (!intent && provider.find && age < ANSWER_MINUTES)
      return { state: "waiting", attemptId: a.id };
    intent ??= {
      intentId: "",
      status: "failed",
      failureReason: "the card processor never received it",
    };
  }
  const known = intent;
  return run((tx) => settleAttempt(deps, tx, orgId, a.id, known, provider));
}

/** Let go of a try the guest walked away from, so that it cannot be paid after another one. */
async function dropAttempt(
  deps: GuestMoneyDeps,
  orgId: string,
  a: AttemptRow,
  provider: PaymentProvider,
  run: TxRunner,
): Promise<boolean> {
  if (a.intentRef && provider.release && provider.checkout !== "redirect") {
    const r = await provider.release(a.intentRef);
    if (!r.released) return false;
  }
  await run((tx) =>
    moneyRepo(tx, orgId).updateAttempt(a.id, {
      state: "dropped",
      nextAction: null,
      settledAt: deps.clock.now().toString(),
    }),
  );
  return true;
}

const withAttempt = (url: string, attemptId: string): string =>
  `${url}${url.includes("?") ? "&" : "?"}attempt=${attemptId}`;

/**
 * The guest pays from their own page (spec 10 §10.4d). The amount is worked out here, never taken
 * from the browser. Three steps so that the processor is never asked inside a transaction: write
 * down that we are about to ask, ask, write down the answer. Whoever loses the line in between
 * finds the try again and learns what became of it.
 */
export async function payByGuest(
  deps: GuestMoneyDeps,
  orgId: string,
  req: PayRequest,
  run: TxRunner,
): Promise<PayResult> {
  const nowIso = deps.clock.now().toString();
  const provider = await run((tx) => paymentsFor(tx, orgId, deps.payments));
  if (provider.kind === "unconfigured")
    throw new GuestMoneyError("no_processor", "online payment is not available");

  const earlier = await run((tx) =>
    moneyRepo(tx, orgId).openAttempts({ bookingId: req.bookingId }),
  );
  const seen = new Set(earlier.map((a) => a.id));
  for (const a of earlier.filter((x) => x.purpose === req.purpose)) {
    const r = await lookAgain(deps, orgId, a, provider, run);
    if (r.state === "paid" || r.state === "waiting") return r;
    // still open: on the processor's page the guest goes on where they were, otherwise it is let go
    if (r.state === "action") {
      if (provider.checkout === "redirect" && (await sameAmount(deps, orgId, req, a, run)))
        return r;
      if (provider.checkout !== "redirect" && !(await dropAttempt(deps, orgId, a, provider, run)))
        return { state: "waiting", attemptId: a.id };
    }
  }

  const start = await run(async (tx) => {
    const repo = moneyRepo(tx, orgId);
    const stay = await repo.facts(req.bookingId, nowIso, true);
    if (!stay) throw new GuestMoneyError("not_found", "booking not found");
    // a second tab pressed the button in the same moment: one of the two waits
    const other = (await repo.openAttempts({ bookingId: stay.bookingId })).find(
      (a) => a.purpose === req.purpose && !seen.has(a.id),
    );
    if (other) return { waitFor: other.id };
    const want = await amountFor(tx, orgId, stay, req, provider);
    if (!want) return null;
    const attemptId = await repo.addAttempt({
      bookingId: stay.bookingId,
      purpose: req.purpose,
      depositId: want.depositId,
      amountMinor: want.amountMinor,
      currency: stay.currency,
      provider: provider.kind,
      source: "guest",
      keepCard: want.keepCard,
      createdBy: null,
      createdAt: nowIso,
    });
    const guest = want.keepCard ? await guestContact(deps, tx, stay.guestId) : null;
    const known = want.keepCard ? await repo.keptCard(stay.bookingId) : null;
    return { ...want, attemptId, stay, guest, customerRef: known?.customerRef ?? null };
  });
  if (!start) return { state: "nothing" };
  if ("waitFor" in start) return { state: "waiting", attemptId: start.waitFor };
  if (!req.token && provider.checkout !== "redirect") {
    await run((tx) =>
      moneyRepo(tx, orgId).updateAttempt(start.attemptId, { state: "dropped", settledAt: nowIso }),
    );
    return { state: "declined", reason: "a card is needed" };
  }

  let intent: PaymentIntent;
  try {
    intent = await twice(() =>
      provider.createIntent({
        amountMinor: start.amountMinor,
        currency: start.stay.currency,
        paymentMethodToken: req.token,
        capture: start.hold ? "manual" : "automatic",
        ...(provider.checkout === "redirect"
          ? { returnUrl: withAttempt(req.returnUrl, start.attemptId) }
          : {}),
        description: `${start.stay.propertyTitle} · ${start.stay.reference}`,
        idempotencyKey: `attempt:${start.attemptId}`,
        metadata: {
          attempt_id: start.attemptId,
          booking_id: start.stay.bookingId,
          purpose: req.purpose,
        },
        ...(start.guest
          ? {
              keepFor: {
                customerRef: start.customerRef,
                name: start.guest.name || start.stay.reference,
                email: start.guest.email,
              },
            }
          : {}),
      }),
    );
  } catch (e) {
    // the try stays open: the sweep finds out what became of it, and nobody is charged twice
    deps.log.warn(
      { attemptId: start.attemptId, err: e instanceof Error ? e.message : String(e) },
      "payment.no_answer",
    );
    return { state: "waiting", attemptId: start.attemptId };
  }
  return run((tx) => settleAttempt(deps, tx, orgId, start.attemptId, intent, provider));
}

async function amountFor(
  tx: Tx,
  orgId: string,
  stay: StayFacts,
  req: Pick<PayRequest, "purpose" | "all" | "keepCard">,
  provider: PaymentProvider,
): Promise<{
  amountMinor: number;
  depositId: string | null;
  hold: boolean;
  keepCard: boolean;
} | null> {
  if (req.purpose === "deposit") {
    const d = await moneyRepo(tx, orgId).deposit(stay.bookingId, true);
    if (d?.state !== "asked") return null;
    const plan = planDeposit({
      terms: d,
      arrival: stay.arrival,
      departure: stay.departure,
      today: stay.today,
      canHold: Boolean(provider.release),
    });
    if (!plan.open) throw new GuestMoneyError("deposit_early", `opens on ${plan.opensOn}`);
    return {
      amountMinor: d.amountMinor,
      depositId: d.id,
      hold: plan.how === "hold",
      keepCard: false,
    };
  }
  const { balance, owed } = stayMoney(stay, stay.today);
  const dueMinor = balance.kind === "due" ? balance.dueMinor : 0;
  const amountMinor = req.all || owed.nowMinor === 0 ? dueMinor : owed.nowMinor;
  if (amountMinor <= 0) return null;
  return {
    amountMinor,
    depositId: null,
    hold: false,
    // nothing left to charge later, nothing to keep a card for
    keepCard: Boolean(req.keepCard && provider.chargeKept && amountMinor < dueMinor),
  };
}

const sameAmount = (
  deps: GuestMoneyDeps,
  orgId: string,
  req: PayRequest,
  a: AttemptRow,
  run: TxRunner,
): Promise<boolean> =>
  run(async (tx) => {
    const stay = await moneyRepo(tx, orgId).facts(req.bookingId, deps.clock.now().toString());
    const provider = await paymentsFor(tx, orgId, deps.payments);
    const want = stay && (await amountFor(tx, orgId, stay, req, provider));
    return want?.amountMinor === a.amountMinor;
  });

/**
 * Charge the card the guest let us keep, for what is due now (spec 10 §10.4d). The same three steps
 * as a payment by the guest; a try that is still open is never followed by a second one.
 */
export async function chargeKeptCard(
  deps: GuestMoneyDeps,
  orgId: string,
  input: { bookingId: string; by: MoneyActor },
  run: TxRunner,
): Promise<PayResult & { card: string }> {
  const nowIso = deps.clock.now().toString();
  const provider = await run((tx) => paymentsFor(tx, orgId, deps.payments));
  const start = await run(async (tx) => {
    const repo = moneyRepo(tx, orgId);
    const stay = await repo.facts(input.bookingId, nowIso, true);
    if (!stay) throw new GuestMoneyError("not_found", "booking not found");
    const card = await repo.keptCard(stay.bookingId);
    if (!card || !provider.chargeKept || card.provider !== provider.kind)
      throw new GuestMoneyError("no_card", "the guest has not let us keep a card");
    const open = (await repo.openAttempts({ bookingId: stay.bookingId })).find(
      (a) => a.purpose === "stay",
    );
    if (open) return { state: "waiting" as const, attemptId: open.id, card };
    const { balance, owed, instalmentsMinor } = stayMoney(stay, stay.today);
    const amountMinor =
      input.by.type === "user"
        ? owed.nowMinor || (balance.kind === "due" ? balance.dueMinor : 0)
        : instalmentsMinor;
    if (amountMinor <= 0) return { state: "nothing" as const, card };
    const attemptId = await repo.addAttempt({
      bookingId: stay.bookingId,
      purpose: "stay",
      depositId: null,
      amountMinor,
      currency: stay.currency,
      provider: provider.kind,
      source: input.by.type === "user" ? "staff" : "auto",
      keepCard: false,
      createdBy: input.by.type === "user" ? input.by.id : null,
      createdAt: nowIso,
    });
    return { state: "go" as const, card, stay, attemptId, amountMinor };
  });
  const card = start.card.label;
  if (start.state === "waiting") return { state: "waiting", attemptId: start.attemptId, card };
  if (start.state === "nothing") return { state: "nothing", card };
  let intent: PaymentIntent;
  try {
    intent = await twice(() =>
      provider.chargeKept!({
        customerRef: start.card.customerRef,
        methodRef: start.card.methodRef,
        amountMinor: start.amountMinor,
        currency: start.stay.currency,
        description: `${start.stay.propertyTitle} · ${start.stay.reference}`,
        idempotencyKey: `attempt:${start.attemptId}`,
        metadata: {
          attempt_id: start.attemptId,
          booking_id: start.stay.bookingId,
          purpose: "stay",
        },
      }),
    );
  } catch (e) {
    deps.log.warn(
      { attemptId: start.attemptId, err: e instanceof Error ? e.message : String(e) },
      "payment.no_answer",
    );
    return { state: "waiting", attemptId: start.attemptId, card };
  }
  const r = await run((tx) => settleAttempt(deps, tx, orgId, start.attemptId, intent, provider));
  return { ...r, card };
}

/**
 * Money that came in without the card processor: cash at the desk, a transfer, a card terminal. It
 * pays the first instalments that are open, however it came.
 */
export async function recordPayment(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: {
    bookingId: string;
    method: PaymentMethod;
    amountMinor: number;
    /** The day it came in, when that was not today. */
    on?: string | null;
    /** The bill it pays, of a stay whose bill was split; the first one when left out. */
    folioId?: string | null;
    by: MoneyActor;
  },
): Promise<string> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0)
    throw new GuestMoneyError("amount", "an amount is required");
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso, true);
  if (!stay) throw new GuestMoneyError("not_found", "booking not found");
  const billing = new DrizzleBillingRepository(tx, orgId);
  const bills = await billing.foliosForBooking(input.bookingId);
  if (input.folioId && !bills.some((f) => f.id === input.folioId))
    throw new GuestMoneyError("not_found", "the bill is not of this stay");
  const id = await billing.addPayment(
    input.folioId ?? (await billing.ensureFolio(input.bookingId)),
    {
      method: input.method,
      amountMinor: input.amountMinor,
      state: "captured",
      receivedAt:
        input.on && input.on < stay.today
          ? new Date(localToInstant(input.on, "12:00", stay.timezone)).toISOString()
          : nowIso,
    },
    input.by.id,
  );
  await repo.refreshAgreement(input.bookingId, nowIso);
  return id;
}

/**
 * The guest takes back their yes to a kept card: it is forgotten here at once, and from then on
 * they are asked with a link when something falls due.
 */
export async function forgetKeptCard(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; by: MoneyActor },
): Promise<boolean> {
  const repo = moneyRepo(tx, orgId);
  const card = await repo.keptCard(input.bookingId);
  if (!card) return false;
  await repo.forgetCard(input.bookingId);
  await auditMoney(deps, tx, orgId, input.by, "payment:forget_card", input.bookingId, {
    card: card.label,
  });
  return true;
}

/** The guest is back from their bank or from the processor's page: what became of it? */
export async function finishPayment(
  deps: GuestMoneyDeps,
  orgId: string,
  input: { bookingId: string; attemptId: string },
  run: TxRunner,
): Promise<PayResult> {
  const { a, provider } = await run(async (tx) => ({
    a: await moneyRepo(tx, orgId).attempt(input.attemptId),
    provider: await paymentsFor(tx, orgId, deps.payments),
  }));
  if (!a || a.bookingId !== input.bookingId) return { state: "nothing" };
  if (a.state !== "open" && a.state !== "dropped") return answerFor(a);
  if (!a.intentRef) return lookAgain(deps, orgId, a, provider, run);
  const intent = await twice(() => provider.confirmIntent(a.intentRef!));
  return run((tx) => settleAttempt(deps, tx, orgId, a.id, intent, provider));
}

/** Every minute at first, then every ten, then once an hour: most answers come at once. */
const timeToLook = (ageMinutes: number, minuteOfHour: number): boolean =>
  ageMinutes >= ANSWER_MINUTES &&
  (ageMinutes < 15 || (ageMinutes < 180 && minuteOfHour % 10 === 0) || minuteOfHour === 0);

/**
 * payments.sweep, every minute: tries nobody came back from (spec 10 §10.4d). A guest who paid and
 * closed the tab has paid; one who walked away has not, and after two days the try is let go.
 */
export async function sweepAttempts(
  deps: GuestMoneyDeps,
): Promise<{ paid: number; failed: number; dropped: number }> {
  const now = deps.clock.now();
  const out = { paid: 0, failed: 0, dropped: 0 };
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ org_id: string }>(
      tx,
      sql`select distinct org_id from payment_attempt where state = 'open'`,
    ),
  );
  const minute = new Date(now.epochMilliseconds).getUTCMinutes();
  for (const { org_id: orgId } of orgs) {
    const run = systemRunner(deps.db, orgId);
    const { open, provider } = await run(async (tx) => ({
      open: await moneyRepo(tx, orgId).openAttempts({ beforeIso: now.toString() }),
      provider: await paymentsFor(tx, orgId, deps.payments),
    }));
    for (const a of open) {
      const age = minutesSince(a.createdAt, now.epochMilliseconds);
      if (!timeToLook(age, minute)) continue;
      try {
        const r = await lookAgain(deps, orgId, a, provider, run);
        if (r.state === "paid") out.paid++;
        else if (r.state === "declined" && provider.checkout !== "redirect") out.failed++;
        else if (
          age > giveUpMinutes(provider) &&
          (await dropAttempt(deps, orgId, a, provider, run))
        )
          out.dropped++;
      } catch (e) {
        deps.log.warn(
          { attemptId: a.id, err: e instanceof Error ? e.message : String(e) },
          "payment.sweep.failed",
        );
      }
    }
  }
  return out;
}
