import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakePaymentProvider, Id, paidOf, type FolioLineKind, type PaymentMethod } from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
  type FolioView,
} from "@pms/db";
import { guestPortal } from "./booking-engine.js";
import { cancelStay, guestCancel } from "./cancellation.js";
import { openTestHouse } from "./house.fixtures.js";
import { recordGivenBack, refundBooking, refundPayment, RefundError } from "./refunds.js";

/**
 * Money that goes back (spec 08 §8.9): it is really sent when the payment service took it, it is
 * never written down when it was not sent, and what a guest owes is the same figure in the list,
 * on the reservation and on their own page.
 */
let h: Awaited<ReturnType<typeof openTestHouse>>;
let payments: FakePaymentProvider;
let policyOf: (cancellation: Record<string, unknown>) => Promise<void>;

beforeAll(async () => {
  h = await openTestHouse("o-refund");
  const home = await h.newListing();
  payments = new FakePaymentProvider();
  await h.run((tx) =>
    new DrizzlePropertyRepository(tx, h.ORG).insertPolicy({
      id: Id.next(),
      propertyId: home.propertyId,
      title: "House terms",
      checkInTime: "15:00",
      checkOutTime: "11:00",
    }),
  );
  policyOf = async (cancellation) => {
    await h.run((tx) =>
      rawRows(
        tx,
        sql`update policy set cancellation = ${JSON.stringify(cancellation)}::jsonb where property_id = ${home.propertyId}`,
      ),
    );
  };
});
afterAll(() => h.close());

const billing = <T>(fn: (r: DrizzleBillingRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzleBillingRepository(tx, h.ORG)));
const bill = async (stay: string): Promise<FolioView> =>
  (await billing((b) => b.foliosForBooking(stay)))[0]!;
const deps = () => ({ ...h.deps(), payments, log: h.log });
/** The sum the way the list, the filters and the exports see it. */
const listed = async (stay: string): Promise<number> => {
  const { rows } = await h.run((tx) =>
    new DrizzleReservationRepository(tx, h.ORG, h.crypto).list({}, "2026-10-01"),
  );
  return rows.find((r) => r.id === stay)!.balanceMinor;
};
const page = (stay: string) => h.run((tx) => guestPortal(h.deps(), tx, h.ORG, stay));

/** Paid on the booking site: the payment service knows this payment by its own number. */
async function paidByCard(stay: string, amountMinor: number): Promise<string> {
  const intent = await payments.createIntent({
    amountMinor,
    currency: "EUR",
    paymentMethodToken: "tok_visa",
    capture: "automatic",
    description: "Stay",
    idempotencyKey: Id.next(),
    metadata: {},
  });
  return pay(stay, "card", amountMinor, intent.intentId);
}
const pay = (stay: string, method: PaymentMethod, amountMinor: number, providerRef?: string) =>
  billing(async (b) =>
    b.addPayment(await b.ensureFolio(stay), {
      method,
      amountMinor,
      ...(providerRef ? { providerRef } : {}),
    }),
  );
const charge = (stay: string, kind: FolioLineKind, description: string, amountMinor: number) =>
  billing(async (b) =>
    b.addLine(await b.ensureFolio(stay), { kind, description, date: "2026-11-01", amountMinor }),
  );
const notices = async (stay: string) =>
  (
    await h.query<{ type: string; payload: { path?: string; params: Record<string, string> } }>(
      sql`select type, payload from outbox_event where type = 'notify.refund_by_hand'`,
    )
  ).filter((n) => JSON.stringify(n.payload).includes(stay));

describe("a refund", () => {
  it("sends a card payment back, and leaves what is owed as it was before the payment", async () => {
    const stay = await h.direct("2026-11-01", "2026-11-03");
    const id = await paidByCard(stay, 20_000);
    expect(await listed(stay)).toBe(0);
    const done = await h.run((tx) =>
      refundPayment(deps(), tx, h.ORG, { paymentId: id, reason: "goodwill" }),
    );
    expect(done).toMatchObject({ bookingId: stay, amountMinor: 20_000, sent: true });
    expect(payments.refunds.at(-1)?.amountMinor).toBe(20_000);
    const f = await bill(stay);
    expect(f.payments.map((p) => [p.state, p.amountMinor])).toEqual([
      ["captured", 20_000],
      ["refunded", -20_000],
    ]);
    expect(await listed(stay)).toBe(20_000);
    expect((await page(stay))!.folio).toMatchObject({
      paidMinor: 20_000,
      refundedMinor: 20_000,
      balanceMinor: 20_000,
      creditMinor: 0,
    });
  });

  it("goes back in parts, never more than came in, and the same step twice is one refund", async () => {
    const stay = await h.direct("2026-11-04", "2026-11-06");
    const id = await paidByCard(stay, 20_000);
    const part = (amountMinor: number) =>
      h.run((tx) =>
        refundPayment(deps(), tx, h.ORG, { paymentId: id, amountMinor, reason: "a broken shower" }),
      );
    const before = payments.refunds.length;
    await part(5_000);
    await expect(part(15_001)).rejects.toMatchObject({ code: "too_much" });
    await part(15_000);
    await expect(part(1)).rejects.toMatchObject({ code: "nothing_left" });
    expect(payments.refunds.slice(before).map((r) => r.amountMinor)).toEqual([5_000, 15_000]);
    expect(paidOf((await bill(stay)).payments)).toBe(0);
  });

  it("is not written down when the payment service refuses", async () => {
    const stay = await h.direct("2026-11-07", "2026-11-09");
    // a payment that this service has never heard of
    const id = await pay(stay, "card", 20_000, "pi_elsewhere");
    payments.refund = async () => ({ refundId: "", status: "failed" });
    try {
      await expect(
        h.run((tx) => refundPayment(deps(), tx, h.ORG, { paymentId: id, reason: "x" })),
      ).rejects.toBeInstanceOf(RefundError);
      expect((await bill(stay)).payments).toHaveLength(1);
      expect(await listed(stay)).toBe(0);
      // whoever hands the money over themselves can still write it down
      const done = await h.run((tx) =>
        refundPayment(deps(), tx, h.ORG, { paymentId: id, reason: "by transfer", byHand: true }),
      );
      expect(done.sent).toBe(false);
      expect(await listed(stay)).toBe(20_000);
    } finally {
      payments = new FakePaymentProvider();
    }
  });

  it("over a whole booking takes the cards and says what is left for a person", async () => {
    const stay = await h.direct("2026-11-10", "2026-11-12");
    await paidByCard(stay, 8_000);
    await paidByCard(stay, 6_000);
    await pay(stay, "cash", 6_000);
    const done = await h.run((tx) =>
      refundBooking(deps(), tx, h.ORG, { bookingId: stay, amountMinor: 20_000, reason: "x" }),
    );
    expect(done).toEqual({ sentMinor: 14_000, byHandMinor: 6_000 });
    expect(payments.refunds.map((r) => r.amountMinor).sort((a, b) => a - b)).toEqual([
      6_000, 8_000,
    ]);
    expect(await listed(stay)).toBe(14_000);
    expect(
      await h.run((tx) =>
        recordGivenBack(deps(), tx, h.ORG, { bookingId: stay, amountMinor: 6_000, reason: "x" }),
      ),
    ).toBe(6_000);
    expect(await listed(stay)).toBe(20_000);
  });
});

describe("a stay that the channel collected", () => {
  it("is not asked for its nights again, only for what was charged here", async () => {
    const b = await h.channel("2026-11-20", "2026-11-22");
    expect(await listed(b.id)).toBe(0);
    let p = (await page(b.id))!;
    expect(p.folio).toMatchObject({ balanceMinor: 0, creditMinor: 0, collectedBy: "Airbnb" });
    await charge(b.id, "tourist_tax", "City tax", 800);
    expect(await listed(b.id)).toBe(800);
    // the payout written down here is the channel's money, not the guest's
    await pay(b.id, "ota_collected", 17_000);
    expect(await listed(b.id)).toBe(800);
    p = (await page(b.id))!;
    expect(p.folio).toMatchObject({ balanceMinor: 800, paidMinor: 0, creditMinor: 0 });
  });

  it("cannot be cancelled here, where only our copy of it would go", async () => {
    const b = await h.channel("2026-11-24", "2026-11-26");
    expect((await page(b.id))!.cancellation).toMatchObject({
      allowed: false,
      onChannel: "Airbnb",
    });
    await expect(guestCancel(engine(), h.ORG, b.id, h.run)).rejects.toMatchObject({
      code: "not_cancellable",
    });
    await expect(
      h.run((tx) =>
        cancelStay(deps(), tx, h.ORG, b.id, { by: { type: "team", userId: h.MANAGER } }),
      ),
    ).rejects.toMatchObject({ code: "not_cancellable" });
    expect((await page(b.id))!.status).not.toBe("cancelled");
  });
});

/** `guestCancel` takes what the booking site takes. */
const engine = () => ({
  ...deps(),
  db: h.handle.db,
  mailer: { send: () => Promise.resolve() },
});

describe("a cancellation", () => {
  it("by the guest gives back everything but the fee, and takes the rest off the bill", async () => {
    await policyOf({ type: "flexible", freeUntilDaysBefore: 60, lateFeePercent: 50 });
    const stay = await h.direct("2026-11-13", "2026-11-15");
    await charge(stay, "extra", "Welcome basket", 1_500);
    await charge(stay, "tax", "VAT", 1_290);
    await charge(stay, "tourist_tax", "City tax", 800);
    await paidByCard(stay, 15_000);
    await paidByCard(stay, 8_590);
    const before = (await page(stay))!;
    expect(before.folio.balanceMinor).toBe(0);
    expect(before.cancellation).toMatchObject({
      allowed: true,
      feeNowMinor: 10_000,
      backMinor: 13_590,
      onlineMinor: 13_590,
      dueMinor: 0,
    });
    const done = await guestCancel(engine(), h.ORG, stay, h.run);
    expect(done).toMatchObject({ feeMinor: 10_000, refundedMinor: 13_590, byHandMinor: 0 });
    expect(payments.refunds.slice(-2).reduce((a, r) => a + r.amountMinor, 0)).toBe(13_590);
    const after = (await page(stay))!;
    expect(after.status).toBe("cancelled");
    expect(after.folio).toMatchObject({ balanceMinor: 0, creditMinor: 0, refundedMinor: 13_590 });
    // the guest reads a bill with a fee on it, not the history of how it came about
    expect(after.folio.lines).toEqual([
      { kind: "cancellation_fee", description: "Cancellation fee", amountMinor: 10_000 },
    ]);
    expect(await listed(stay)).toBe(0);
    expect(await notices(stay)).toEqual([]);
  });

  it("tells somebody when a part of the money has to be handed over", async () => {
    await policyOf({ type: "flexible", freeUntilDaysBefore: 0, lateFeePercent: 100 });
    const stay = await h.direct("2026-11-16", "2026-11-18");
    await paidByCard(stay, 12_000);
    await pay(stay, "cash", 8_000);
    const done = await guestCancel(engine(), h.ORG, stay, h.run);
    expect(done).toMatchObject({ feeMinor: 0, refundedMinor: 12_000, byHandMinor: 8_000 });
    expect(await listed(stay)).toBe(-8_000);
    expect((await page(stay))!.folio.creditMinor).toBe(8_000);
    const [told] = await notices(stay);
    expect(told!.payload.params).toMatchObject({ amount: "€80", amount_fr: "80\u00a0€" });
  });

  it("by the team goes by the policy of that home, can be without a fee, and moves no money by itself", async () => {
    await policyOf({ type: "non_refundable" });
    const cancel = (stay: string, fee: boolean) =>
      h.run((tx) =>
        cancelStay(deps(), tx, h.ORG, stay, {
          by: { type: "team", userId: h.MANAGER },
          fee,
          refund: false,
        }),
      );
    const strict = await h.direct("2026-11-27", "2026-11-29");
    expect(await cancel(strict, true)).toMatchObject({ feeMinor: 20_000, dueMinor: 20_000 });
    expect(await listed(strict)).toBe(20_000);
    const sent = payments.refunds.length;
    const kind = await h.direct("2026-11-27", "2026-11-29");
    await paidByCard(kind, 20_000);
    expect(await cancel(kind, false)).toMatchObject({
      feeMinor: 0,
      backMinor: 20_000,
      refundedMinor: 0,
    });
    expect(payments.refunds).toHaveLength(sent);
    expect(await listed(kind)).toBe(-20_000);
    await expect(cancel(kind, false)).rejects.toMatchObject({ code: "not_cancellable" });
  });
});
