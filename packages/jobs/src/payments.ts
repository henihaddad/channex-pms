import {
  asSystem,
  DrizzleBillingRepository,
  DrizzlePaymentRequestRepository,
  DrizzlePaymentRuleRepository,
  rawRows,
  sql,
  staysWithDuePayments,
  withoutTenant,
  type ScheduledPayment,
  type StayMoney,
  type Tx,
} from "@pms/db";
import { DAY_BEGINS_AT } from "@pms/core";
import { refreshInstalments } from "./instalments.js";
import { notifyTeam } from "./notifications.js";
import {
  askForPayment,
  daytime,
  moneyNotice,
  PaymentLinkError,
  sendPaymentLink,
  type PaymentJobDeps,
} from "./payment-requests.js";

/** Refusals of a stored card after which a person takes over (spec 10 §10.4b). */
const MAX_TRIES = 6;

export interface Collected {
  /** Charged to a card that the booking came with. */
  charged: number;
  /** The guest got a link to pay by. */
  asked: number;
  failed: number;
  /** Nothing was left to collect: the stay was cancelled, or paid in another way. */
  cancelled: number;
}

/**
 * payments.collect: collects the instalments of the payment rules once their day has come (spec
 * 10 §10.4b), in the morning of the listing. Each is worked out from the bill of today first. A
 * stored card is charged, once a day and at most six times; a guest without one gets a payment
 * link. What neither can collect is handed to a person. One stay that fails stops no other.
 */
export async function collectDuePayments(deps: PaymentJobDeps): Promise<Collected> {
  const done: Collected = { charged: 0, asked: 0, failed: 0, cancelled: 0 };
  // where a day begins first: due anywhere, and each stay then goes by its own listing's day
  const latest = deps.clock.today(DAY_BEGINS_AT).toString();
  const stays = await withoutTenant(deps.db, (tx) => staysWithDuePayments(tx, latest));
  for (const s of stays) {
    const today = deps.clock.today(s.timezone).toString();
    if (s.dueOn > today || !daytime(deps.clock, s.timezone)) continue;
    try {
      await collectStay(deps, s.orgId, s.bookingId, today, done);
    } catch (e) {
      done.failed++;
      deps.log.error(
        { bookingId: s.bookingId, err: e instanceof Error ? e.message : String(e) },
        "payments.collect.error",
      );
    }
  }
  return done;
}

async function collectStay(
  deps: PaymentJobDeps,
  orgId: string,
  bookingId: string,
  today: string,
  done: Collected,
): Promise<void> {
  const { due, card, cancelled } = await asSystem(deps.db, orgId, async (tx) => {
    const now = await refreshInstalments(deps, tx, orgId, bookingId);
    const [b] = await rawRows<{ status: string; card: string | null }>(
      tx,
      sql`select b.status, (select pi.provider_token_ref from payment_instrument pi
            where pi.booking_id = b.id and pi.provider_token_ref is not null limit 1) as card
          from booking b where b.id = ${bookingId}`,
    );
    return {
      due: now.filter((i) => i.dueOn <= today && i.triedOn !== today),
      card: b?.card ?? null,
      cancelled: b?.status === "cancelled",
    };
  });
  if (cancelled) done.cancelled++;
  for (const i of due) {
    if (i.amountMinor === 0) {
      await settle(deps, orgId, i.id, { state: "cancelled" });
      done.cancelled++;
    } else if (card) done[await charge(deps, orgId, i, card, today)]++;
    else done[await ask(deps, orgId, i, today)]++;
  }
}

type Settled = Parameters<DrizzlePaymentRuleRepository["settleInstalment"]>[1];
const settle = (deps: PaymentJobDeps, orgId: string, id: string, to: Settled): Promise<void> =>
  asSystem(deps.db, orgId, (tx) =>
    new DrizzlePaymentRuleRepository(tx, orgId).settleInstalment(id, to),
  );

async function charge(
  deps: PaymentJobDeps,
  orgId: string,
  i: ScheduledPayment,
  card: string,
  today: string,
): Promise<"charged" | "failed"> {
  const intent = await deps.payments
    .createIntent({
      amountMinor: i.amountMinor,
      currency: i.currency,
      paymentMethodToken: card,
      capture: "automatic",
      description: i.name,
      // one charge per try: a job that died after the charge finds it again instead of repeating it
      idempotencyKey: `schedule:${i.id}:${String(i.attempts)}`,
      metadata: { booking_id: i.bookingId, schedule_id: i.id },
    })
    .catch(async (e: unknown) => {
      // the service did not answer, so nobody knows what became of it: the same try goes on tomorrow
      await settle(deps, orgId, i.id, {
        state: "scheduled",
        triedOn: today,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    });
  if (intent.status === "succeeded" || intent.status === "requires_capture") {
    await asSystem(deps.db, orgId, async (tx) => {
      const billing = new DrizzleBillingRepository(tx, orgId);
      const paymentId = await billing.addPayment(await billing.ensureFolio(i.bookingId), {
        method: "card",
        amountMinor: i.amountMinor,
        state: intent.status === "requires_capture" ? "held" : "captured",
        providerRef: intent.intentId,
      });
      await new DrizzlePaymentRuleRepository(tx, orgId).settleInstalment(i.id, {
        state: "paid",
        triedOn: today,
        paymentId,
      });
    });
    return "charged";
  }
  const last = i.attempts + 1 >= MAX_TRIES;
  await asSystem(deps.db, orgId, async (tx) => {
    await new DrizzlePaymentRuleRepository(tx, orgId).settleInstalment(i.id, {
      state: last ? "failed" : "scheduled",
      triedOn: today,
      declined: true,
      error: intent.failureReason ?? "declined",
    });
    if (last) await handOver(deps, tx, orgId, i, "declined");
  });
  return "failed";
}

/** No card came with the booking, so the guest gets a link (spec 10 §10.4c). */
async function ask(
  deps: PaymentJobDeps,
  orgId: string,
  i: ScheduledPayment,
  today: string,
): Promise<"asked" | "failed"> {
  return asSystem(deps.db, orgId, async (tx) => {
    const rules = new DrizzlePaymentRuleRepository(tx, orgId);
    try {
      const request = await askForPayment(deps, tx, orgId, {
        bookingId: i.bookingId,
        kind: "part",
        amountMinor: i.amountMinor,
        scheduleId: i.id,
      });
      await rules.settleInstalment(i.id, { state: "scheduled", triedOn: today });
      if (await sendPaymentLink(deps, tx, orgId, request, { what: "instalment" })) return "asked";
      await handOver(deps, tx, orgId, i, "no_address");
    } catch (e) {
      if (!(e instanceof PaymentLinkError)) throw e;
      await rules.settleInstalment(i.id, { state: "failed", triedOn: today, error: e.code });
      await handOver(deps, tx, orgId, i, e.code === "airbnb" ? "airbnb" : "no_payments");
    }
    return "failed";
  });
}

type WhyByHand = "declined" | "no_address" | "no_payments" | "airbnb";
const BY_HAND: Record<WhyByHand, Record<"en" | "fr" | "ar", string>> = {
  declined: {
    en: "the card was refused six times",
    fr: "la carte a été refusée six fois",
    ar: "رُفضت البطاقة ست مرات",
  },
  no_address: {
    en: "the booking has no email address",
    fr: "la réservation n’a pas d’adresse e-mail",
    ar: "لا يوجد عنوان بريد إلكتروني في الحجز",
  },
  no_payments: {
    en: "no payment service is connected",
    fr: "aucun service de paiement n’est connecté",
    ar: "لا توجد خدمة دفع مرتبطة",
  },
  airbnb: {
    en: "Airbnb wants it asked for on Airbnb",
    fr: "Airbnb veut que la demande passe par Airbnb",
    ar: "تشترط Airbnb طلبه عبر Airbnb",
  },
};

/** Money that no program can collect is somebody's job, and they have to hear of it. */
async function handOver(
  deps: PaymentJobDeps,
  tx: Tx,
  orgId: string,
  i: ScheduledPayment,
  why: WhyByHand,
): Promise<void> {
  const stay: StayMoney | null = await new DrizzlePaymentRequestRepository(
    tx,
    orgId,
    deps.crypto,
  ).stay(i.bookingId);
  if (!stay) return;
  const { params, ...notice } = moneyNotice(stay, i.amountMinor);
  const detail = BY_HAND[why];
  await notifyTeam(tx, orgId, deps.clock.now().toString(), {
    kind: "payment_by_hand",
    to: null,
    ...notice,
    params: { ...params, detail: detail.en, detail_fr: detail.fr, detail_ar: detail.ar },
    dedupeKey: i.id,
  });
}
