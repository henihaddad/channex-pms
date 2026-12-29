import {
  localTime,
  moneyNotBack,
  refundRefusal,
  stepsFor,
  type AlertType,
  type Clock,
  type PaymentMethod,
  type RefundRefusal,
  type StuckStep,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleDepositRepository,
  DrizzleRefundRepository,
  moneyStuck,
  portfolioZone,
  refundsNamed,
  withoutTenant,
  type Db,
  type MoneyStuck,
  type Tx,
  type WentBack,
} from "@pms/db";
import { attemptsOf, minutesSince, SAFE_TO_REPEAT_MINUTES, type AttemptDeps } from "./attempts.js";
import { followPayments } from "./booking-money.js";
import { eachOfOrgs } from "./each-org.js";

/**
 * Money on its way back to a guest's card (spec 10 §10.4b, PAY-9): a refund of a stay
 * (`refunds.ts`), a damage deposit (`deposits.ts`), a payment that came too late (`checkout.ts`).
 * Whatever goes back is written down before the processor is asked, so a line that breaks loses
 * nothing: `payments.sweep` asks again, and what will not go is somebody's to see to.
 */

/** What became of it. Null when nobody knows: it is asked for again, with the same key. */
export type SentBack = { done: true; ref: string } | { done: false; why: string } | null;

/** What somebody does about one that did not go back (`stepsFor`), and how they handed it over. */
export interface SeeTo {
  id: string;
  step: StuckStep;
  /** For `byHand`; the way it was paid when left out. */
  method?: PaymentMethod;
}
/**
 * What came of it. `done`: the guest has it. `way`: nobody answered, it is asked for again by
 * itself. `open`: it is known now that it never went. `closed`: somebody was quicker, or the guest
 * has nothing to come any more.
 */
export type StuckEnd =
  { state: "done" | "way" | "open" | "closed" } | { state: "refused"; why: RefundRefusal };
export const endOf = (end: SentBack): StuckEnd => {
  if (end === null) return { state: "way" };
  return end.done ? { state: "done" } : { state: "refused", why: refundRefusal(end.why) };
};
/** Whether this can be done about one of which the processor said that. */
export const mayStep = (step: StuckStep, why: string | null): boolean =>
  why !== null && stepsFor(refundRefusal(why)).includes(step);

/** The key makes it one refund however often it is asked for; a new `askedAt` makes it another. */
export const backKey = (what: string, id: string, askedAt: string): string =>
  `${what}:${id}:${String(Date.parse(askedAt))}`;

/** Ask the processor to send an amount back to where a payment came from; once more when no answer comes. */
export async function sendBack(
  { payments, log }: Pick<AttemptDeps, "payments" | "log">,
  r: { intentRef: string; amountMinor: number; key: string },
): Promise<SentBack> {
  const ask = () => payments.refund(r.intentRef, r.amountMinor, r.key);
  try {
    const a = await ask().catch(ask);
    return a.status === "succeeded"
      ? { done: true, ref: a.refundId }
      : { done: false, why: (a.reason ?? "refused").slice(0, 300) };
  } catch (err) {
    log.warn({ key: r.key, err }, "money_back.no_answer");
    return null;
  }
}

/** The processor has forgotten the request by now: asked again, it might pay twice. */
export const tooLateToRepeat = (askedAt: string, clock: Clock): boolean =>
  minutesSince(askedAt, clock) > SAFE_TO_REPEAT_MINUTES;

const STUCK: AlertType = "refund_refused";
const alertOf = ({ what, id, ...m }: MoneyStuck) => moneyNotBack({ ...m, key: `${what}:${id}` });

/**
 * Raises an alert for money a guest has to come and that would not go back, and closes those
 * somebody has seen to, or that went through on another day. Called whenever one of them ends.
 */
export async function watchMoneyBack(
  tx: Tx,
  orgId: string,
  nowMs: number,
): Promise<{ raised: number; resolved: number }> {
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  const live = (await moneyStuck(tx, orgId, new Date(nowMs).toISOString())).map(alertOf);
  const raised =
    live.length === 0
      ? 0
      : await alerts.raise(live, localTime(nowMs, await portfolioZone(tx, orgId)).date);
  const resolved = (await alerts.hasLiveAlert([STUCK]))
    ? await alerts.resolveStale(
        STUCK,
        live.map((a) => a.key),
      )
    : 0;
  return { raised, resolved };
}

/** A bank may send a refund back for a month, and one that waits for our balance fails after 45 days. */
const RETURNS_WITHIN_DAYS = 80;

/**
 * refunds.returned: once a day, look for money that had gone back to a card and did not arrive. It
 * is with the host again, and its guest has it to come: each is where it was before it went, with
 * what the bank said, and somebody here is told.
 */
export async function findReturnedMoney(
  deps: AttemptDeps & { db: Db },
): Promise<{ found: number }> {
  const { payments, clock, db, log } = deps;
  if (!("refundsReturned" in payments)) return { found: 0 };
  const since = clock.now().subtract({ hours: 24 * RETURNS_WITHIN_DAYS });
  const cameBack = await payments.refundsReturned(since.toString());
  if (cameBack.length === 0) return { found: 0 };
  const why = new Map(cameBack.map((r) => [r.refundId, r.reason]));
  const ours = await withoutTenant(db, (tx) => refundsNamed(tx, [...why.keys()]));
  const found = await eachOfOrgs(log, "refunds.returned", ours, (r) =>
    asSystem(db, r.orgId, async (tx) => {
      await NOT_BACK[r.what](deps, tx, r.orgId, r.id, (why.get(r.ref) ?? "").slice(0, 300));
      await watchMoneyBack(tx, r.orgId, clock.now().epochMilliseconds);
      return r.id;
    }),
  );
  return { found: found.filter(Boolean).length };
}

/** Each as it stands while its money has not gone back. */
const NOT_BACK: Readonly<
  Record<
    WentBack,
    (deps: AttemptDeps, tx: Tx, orgId: string, id: string, why: string) => Promise<void>
  >
> = {
  async refund(deps, tx, orgId, id, why) {
    const repo = new DrizzleRefundRepository(tx);
    const r = await repo.get(id, true);
    if (r?.state !== "refunded") return;
    await repo.update(id, { state: "failed", lastError: why });
    await followPayments(deps, tx, orgId, r.bookingId);
  },
  async deposit(_deps, tx, orgId, id, why) {
    const repo = new DrizzleDepositRepository(tx, orgId);
    if (["returned", "part_kept"].includes((await repo.get(id, true))?.state ?? ""))
      await repo.update(id, { state: "settling", lastError: why, refundRef: null });
  },
  async payment(deps, tx, orgId, id, why) {
    const attempts = attemptsOf(tx, orgId);
    if ((await attempts.get(id, true))?.state !== "returned") return;
    const settledAt = deps.clock.now().toString();
    await attempts.update(id, { state: "returning", failure: why, refundRef: null, settledAt });
  },
};
