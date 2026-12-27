import {
  soldHere,
  type Clock,
  type Crypto,
  type Mailer,
  type PaymentIntent,
  type PaymentProvider,
} from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleReservationRepository,
  DrizzleTermsRepository,
  duePayments,
  rawRows,
  sql,
  unfinishedPayments,
  withoutTenant,
  type Db,
  type ScheduledPayment,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { amountText } from "./amount-text.js";
import { followPayments, stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";

/**
 * Money that is due after the booking was made (spec 10 §10.4b): an instalment the payment
 * rules worked out, or an amount somebody asked for. A card the guest left is charged on the
 * day; without one the guest gets a page of their own to pay on, by mail or by a link the host
 * copies. Whatever is taken lands on the folio, and what is still open follows it.
 */
export interface PaymentsDeps {
  db: Db;
  payments: PaymentProvider;
  clock: Clock;
  crypto: Crypto;
  mailer: Mailer;
  log: Logger;
  /** Public base URL, for the address of the payment page. */
  appUrl?: string;
}

/** Can a guest pay online at all here? Without a processor nobody is sent to a page that declines them. */
export const takesPayments = (payments: PaymentProvider): boolean =>
  payments.kind !== "unconfigured";

// ---- the guest's payment page (PAY-7) ---------------------------------------------------------------

/** The address of the page for one amount: the same one each time it is asked for. */
export async function paymentLink(
  deps: Pick<PaymentsDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<string> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const sealed = await schedule.linkToken(id);
  const token = sealed ? await deps.crypto.open(sealed) : deps.crypto.randomToken(24);
  if (!sealed)
    await schedule.setLink(id, {
      hash: deps.crypto.sha256Hex(token),
      sealed: await deps.crypto.seal(token),
    });
  return `${(deps.appUrl ?? "").replace(/\/+$/, "")}/pay/${token}`;
}

export interface PaymentPage {
  id: string;
  bookingId: string;
  /** `closed`: no longer owed, because the stay was cancelled, changed or paid another way. */
  state: "open" | "paid" | "closed";
  note: string | null;
  /** What paying takes: a payment that was started keeps the amount it was started for. */
  amountMinor: number;
  currency: string;
  dueOn: string;
  paidAt: string | null;
  reference: string;
  property: { id: string; title: string; photoUrl: string | null };
  arrivalDate: string;
  departureDate: string;
  guestName: string | null;
  /** Everything the stay costs, and what has been paid of it. */
  costMinor: number;
  receivedMinor: number;
  /** What is still to come after this amount. */
  later: Array<{ dueOn: string; amountMinor: number }>;
}

export async function paymentPage(
  deps: Pick<PaymentsDeps, "crypto">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<PaymentPage | null> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const p = await schedule.get(id);
  if (!p) return null;
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(p.bookingId);
  const who = await contact(deps, tx, orgId, p.bookingId);
  if (!stay || !who) return null;
  return {
    id: p.id,
    bookingId: p.bookingId,
    state: p.state === "paid" ? "paid" : p.state === "scheduled" ? "open" : "closed",
    note: p.note,
    amountMinor: p.intentMinor ?? p.amountMinor,
    currency: p.currency,
    dueOn: p.dueOn,
    paidAt: p.state === "paid" ? p.settledAt : null,
    reference: who.reference,
    property: { id: stay.propertyId, title: who.propertyTitle, photoUrl: who.photoUrl },
    arrivalDate: stay.arrivalDate,
    departureDate: stay.departureDate,
    guestName: who.name || null,
    costMinor: stayCost(stay),
    receivedMinor: stay.receivedMinor,
    later: (await schedule.list(p.bookingId))
      .filter((x) => x.id !== p.id && x.state === "scheduled" && x.dueOn >= p.dueOn)
      .map((x) => ({ dueOn: x.dueOn, amountMinor: x.amountMinor })),
  };
}

interface Contact {
  name: string;
  fullName: string;
  email: string | null;
  locale: string;
  propertyTitle: string;
  photoUrl: string | null;
  reference: string;
}

/** Who to write to about a booking, and in which language. */
async function contact(
  deps: Pick<PaymentsDeps, "crypto">,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<Contact | null> {
  const [r] = await rawRows<{
    title: string;
    photo: string | null;
    code: string | null;
    guestId: string | null;
    language: string | null;
  }>(
    tx,
    sql`select p.title, coalesce(b.ota_reservation_code, b.channex_booking_id) as code, b.guest_id as "guestId", g.language,
          coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position limit 1), p.settings #>> '{content,photos,0}') as photo
        from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id where b.id = ${bookingId}`,
  );
  if (!r) return null;
  const pii = r.guestId
    ? await new DrizzleReservationRepository(tx, orgId, deps.crypto).guestPii(r.guestId)
    : null;
  return {
    name: pii?.name ?? "",
    fullName: `${pii?.name ?? ""} ${pii?.surname ?? ""}`.trim(),
    email: pii?.email ?? null,
    locale: r.language ?? "en",
    propertyTitle: r.title,
    photoUrl: r.photo,
    reference: r.code ?? bookingId,
  };
}

export interface PayInput {
  /** From the pay button; a retry with the same key is the same payment. */
  idempotencyKey: string;
  paymentMethodToken: string | null;
  /** Keep the card for the amounts still to come; the guest was told so on the page. */
  keepCard: boolean;
  /** Where a hosted checkout sends the guest back to. */
  returnUrl: string;
}

export type PayResult =
  | { state: "paid" }
  | { state: "closed" }
  | { state: "requires_action"; nextAction: string }
  | { state: "declined"; reason: string };

/** Pay one amount: read it, talk to the processor outside any transaction, write down what it did. */
export async function payScheduled(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  input: PayInput,
  run: TxRunner,
): Promise<PayResult> {
  const found = await run(async (tx) => {
    const p = await new DrizzlePaymentScheduleRepository(tx, orgId).get(id);
    return p && { p, who: await contact(deps, tx, orgId, p.bookingId) };
  });
  if (!found) return { state: "closed" };
  const { p, who } = found;
  if (p.state === "paid") return { state: "paid" };
  // an amount that was dropped can still be finished if the guest had started paying it
  if (p.state !== "scheduled" && !p.intentId) return { state: "closed" };
  const amountMinor = p.intentMinor ?? p.amountMinor;
  const redirect = deps.payments.checkout === "redirect";
  const intent = p.intentId
    ? await deps.payments.confirmIntent(p.intentId)
    : await deps.payments.createIntent({
        amountMinor,
        currency: p.currency,
        paymentMethodToken: input.paymentMethodToken ?? "",
        capture: "automatic",
        ...(redirect ? { returnUrl: input.returnUrl } : {}),
        description: `${p.name} · ${who?.reference ?? p.bookingId}`,
        idempotencyKey: `schedule:${id}:${input.idempotencyKey}`,
        metadata: { booking_id: p.bookingId, schedule_id: id },
        ...(input.keepCard && deps.payments.keepsCards && who?.email
          ? { keepFor: { name: who.fullName, email: who.email } }
          : {}),
      });
  if (intent.status === "requires_action") {
    await run((tx) =>
      new DrizzlePaymentScheduleRepository(tx, orgId).started(id, {
        id: intent.intentId,
        amountMinor,
        at: deps.clock.now().toString(),
      }),
    );
    return { state: "requires_action", nextAction: intent.nextAction ?? "" };
  }
  if (intent.status === "failed") {
    await run((tx) => new DrizzlePaymentScheduleRepository(tx, orgId).started(id, null));
    return { state: "declined", reason: intent.failureReason ?? "" };
  }
  const receipt = await run((tx) => settle(deps, tx, orgId, id, intent, amountMinor));
  await mail(deps, receipt);
  return { state: "paid" };
}

type Mail = Parameters<Mailer["send"]>[0];

/**
 * Money was taken for an amount: on the folio, on the amount itself, and off what is asked
 * next. Answers with the guest's receipt, or null when this very charge was written down
 * before (a double click, or the sweep and the guest arriving together).
 */
async function settle(
  deps: PaymentsDeps,
  tx: Tx,
  orgId: string,
  id: string,
  intent: PaymentIntent,
  amountMinor: number,
): Promise<Mail | null> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const p = await schedule.get(id, true);
  if (!p) return null;
  const known = await rawRows<{ id: string }>(
    tx,
    sql`select id from payment where provider_ref = ${intent.intentId} and refund_of is null`,
  );
  if (known.length > 0) return null;
  const billing = new DrizzleBillingRepository(tx, orgId);
  const paymentId = await billing.addPayment(await billing.ensureFolio(p.bookingId), {
    method: "card",
    amountMinor,
    state: intent.status === "requires_capture" ? "held" : "captured",
    providerRef: intent.intentId,
  });
  await schedule.paid(id, paymentId, amountMinor);
  if (intent.savedCard)
    await schedule.keepCard(p.bookingId, await deps.crypto.seal(intent.savedCard));
  await followPayments(deps, tx, orgId, p.bookingId);
  const who = await contact(deps, tx, orgId, p.bookingId);
  if (!who?.email) return null;
  const next = (await schedule.list(p.bookingId)).find((x) => x.state === "scheduled");
  const price = (minor: number): string => amountText(minor, p.currency, who.locale);
  return {
    to: who.email,
    template: "payment_received",
    locale: who.locale,
    params: {
      name: who.name,
      property: who.propertyTitle,
      reference: who.reference,
      amount: price(amountMinor),
      ...(next ? { nextAmount: price(next.amountMinor), nextDate: next.dueOn } : {}),
    },
  };
}

/** Mail that follows from something already done: a failure is logged, and undoes nothing. */
async function mail(deps: PaymentsDeps, m: Mail | null): Promise<boolean> {
  if (!m) return false;
  try {
    await deps.mailer.send(m);
    return true;
  } catch (e) {
    deps.log.error(
      { template: m.template, err: e instanceof Error ? e.message : String(e) },
      "payments.mail_failed",
    );
    return false;
  }
}

// ---- asking (PAY-7) ----------------------------------------------------------------------------------

export interface PaymentRequest {
  bookingId: string;
  currency: string;
  amountMinor: number;
  dueOn: string;
  note: string | null;
  requestedBy: string | null;
}

/** An amount a person asks a guest for; what the rules still expect is asked for less it. */
export async function requestPayment(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  r: PaymentRequest,
): Promise<string> {
  const id = await new DrizzlePaymentScheduleRepository(tx, orgId).request({
    ...r,
    name: "Payment request",
  });
  await followPayments(deps, tx, orgId, r.bookingId);
  return id;
}

/** Drop an amount that is still open. The rules may ask for it again, where one expects it. */
export async function cancelPayment(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  p: Pick<ScheduledPayment, "id" | "bookingId">,
): Promise<void> {
  await new DrizzlePaymentScheduleRepository(tx, orgId).cancel(p.id);
  await followPayments(deps, tx, orgId, p.bookingId);
}

export type AskOutcome = "asked" | "no_email" | "closed" | "not_sent";

/** Mail the guest the link to one amount, now. */
export async function askForPayment(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  template: "payment_due" | "payment_reminder" | "payment_declined" = "payment_due",
): Promise<AskOutcome> {
  const r = await run(async (tx) => {
    const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
    const p = await schedule.get(id);
    if (!p || p.state !== "scheduled") return "closed" as const;
    const who = await contact(deps, tx, orgId, p.bookingId);
    if (!who?.email) return "no_email" as const;
    const stay = await new DrizzleTermsRepository(tx, orgId).stay(p.bookingId);
    return {
      to: who.email,
      template,
      locale: who.locale,
      params: {
        name: who.name,
        property: who.propertyTitle,
        reference: who.reference,
        arrival: stay?.arrivalDate ?? "",
        departure: stay?.departureDate ?? "",
        amount: amountText(p.amountMinor, p.currency, who.locale),
        dueOn: p.dueOn,
        ...(p.note ? { note: p.note } : {}),
        url: await paymentLink(deps, tx, orgId, id),
      },
    };
  });
  if (typeof r === "string") return r;
  if (!(await mail(deps, r))) return "not_sent";
  await run((tx) =>
    new DrizzlePaymentScheduleRepository(tx, orgId).asked(id, deps.clock.now().toString()),
  );
  return "asked";
}

/** Charge the card the guest left for one amount (PAY-8). */
export async function chargeKeptCard(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const found = await run(async (tx) => {
    const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
    const p = await schedule.get(id);
    if (!p || p.state !== "scheduled") return null;
    const sealed = await schedule.savedCard(p.bookingId);
    const who = await contact(deps, tx, orgId, p.bookingId);
    return { p, card: sealed ? await deps.crypto.open(sealed) : null, reference: who?.reference };
  });
  if (!found?.card || !deps.payments.chargeSaved) return { ok: false, reason: "no card kept" };
  const { p, card } = found;
  let intent: PaymentIntent;
  try {
    intent = await deps.payments.chargeSaved(card, {
      amountMinor: p.amountMinor,
      currency: p.currency,
      description: `${p.name} · ${found.reference ?? p.bookingId}`,
      // the same charge until its outcome is known, a new one after a refusal
      idempotencyKey: `schedule:${id}:card:${String(p.attempts)}`,
      metadata: { booking_id: p.bookingId, schedule_id: id },
    });
  } catch (e) {
    // the processor could not be reached: nothing is known, the same charge is asked again later
    const reason = e instanceof Error ? e.message : String(e);
    deps.log.warn({ scheduleId: id, err: reason }, "payments.charge_unreachable");
    return { ok: false, reason };
  }
  if (intent.status !== "succeeded" && intent.status !== "requires_capture") {
    const reason = intent.failureReason ?? "declined";
    await run((tx) =>
      new DrizzlePaymentScheduleRepository(tx, orgId).refused(
        id,
        reason,
        deps.clock.now().toString(),
      ),
    );
    return { ok: false, reason };
  }
  const receipt = await run((tx) => settle(deps, tx, orgId, id, intent, p.amountMinor));
  await mail(deps, receipt);
  return { ok: true };
}

// ---- payments.collect ----------------------------------------------------------------------------------

export interface CollectRun {
  /** Kept cards charged, and refused. */
  charged: number;
  failed: number;
  /** Guests sent the link to their page. */
  asked: number;
  cancelled: number;
  /** Payments guests had finished without coming back to our page. */
  found: number;
}

/**
 * payments.collect: every quarter of an hour, take or ask for the amounts whose day has come at
 * their property. A refused card is tried again the next day, three times in all, and the guest
 * is told at the first refusal. A guest is asked twice, three days apart and between nine and
 * eight in the evening where the stay is; after that the amount waits for the host as overdue.
 */
export async function collectDuePayments(deps: PaymentsDeps): Promise<CollectRun> {
  const now = deps.clock.now().toString();
  const out: CollectRun = { charged: 0, failed: 0, asked: 0, cancelled: 0, found: 0 };
  for (const u of await withoutTenant(deps.db, (tx) => unfinishedPayments(tx, now))) {
    try {
      const intent = await deps.payments.confirmIntent(u.intentId);
      if (intent.status !== "succeeded" && intent.status !== "requires_capture") continue;
      const receipt = await asSystem(deps.db, u.orgId, async (tx) => {
        const p = await new DrizzlePaymentScheduleRepository(tx, u.orgId).get(u.id);
        return p && settle(deps, tx, u.orgId, u.id, intent, p.intentMinor ?? p.amountMinor);
      });
      await mail(deps, receipt);
      out.found++;
    } catch (e) {
      deps.log.warn(
        { scheduleId: u.id, err: e instanceof Error ? e.message : String(e) },
        "payments.unfinished_unreadable",
      );
    }
  }
  if (!takesPayments(deps.payments)) return out;
  for (const item of await withoutTenant(deps.db, (tx) => duePayments(tx, now))) {
    try {
      const r = await collectOne(deps, item);
      if (r) out[r]++;
    } catch (e) {
      out.failed++;
      deps.log.error(
        { scheduleId: item.id, err: e instanceof Error ? e.message : String(e) },
        "payments.collect.error",
      );
    }
  }
  if (out.charged + out.failed + out.asked + out.cancelled + out.found > 0)
    deps.log.info(out, "payments.collect.done");
  return out;
}

async function collectOne(
  deps: PaymentsDeps,
  item: ScheduledPayment & { orgId: string },
): Promise<keyof CollectRun | null> {
  const run: TxRunner = (fn) => asSystem(deps.db, item.orgId, fn);
  const now = await run(async (tx) => {
    // the stay may have moved since the plan was written: ask for what is owed today
    await followPayments(deps, tx, item.orgId, item.bookingId);
    const schedule = new DrizzlePaymentScheduleRepository(tx, item.orgId);
    const p = await schedule.get(item.id);
    const terms = new DrizzleTermsRepository(tx, item.orgId);
    const stay = await terms.stay(item.bookingId);
    if (!p || p.state !== "scheduled" || !stay) return null;
    return {
      p,
      card: (await schedule.savedCard(item.bookingId)) !== null,
      // a channel's guest is never written to by this job: the channel's rules come first
      ask: soldHere(stay.otaName) && ((await terms.get(item.bookingId))?.askGuest ?? false),
    };
  });
  if (!now) return "cancelled";
  if (now.card && now.p.kind === "rule" && deps.payments.chargeSaved && now.p.attempts < 3) {
    const r = await chargeKeptCard(deps, item.orgId, item.id, run);
    if (r.ok) return "charged";
    if (now.p.attempts === 0 && now.ask)
      await askForPayment(deps, item.orgId, item.id, run, "payment_declined");
    return "failed";
  }
  if (!now.ask) return null;
  const outcome = await askForPayment(
    deps,
    item.orgId,
    item.id,
    run,
    now.p.asks === 0 ? "payment_due" : "payment_reminder",
  );
  return outcome === "asked" ? "asked" : null;
}
