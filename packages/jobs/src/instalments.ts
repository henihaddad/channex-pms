import { replanInstalments, type Clock, type DomainEvent } from "@pms/core";
import {
  asSystem,
  DrizzlePaymentRuleRepository,
  type Db,
  type ScheduledBill,
  type ScheduledPayment,
  type Tx,
} from "@pms/db";

/** The instalments of a stay as its bill is now; nothing is written. */
export function instalmentsNow(
  deps: { clock: Clock },
  schedule: readonly ScheduledPayment[],
  bill: ScheduledBill,
): ScheduledPayment[] {
  if (bill.cancelled) return [];
  const waiting = schedule.filter((i) => i.state === "scheduled");
  const now = replanInstalments(waiting, {
    ...bill,
    today: deps.clock.today(bill.timezone).toString(),
  });
  return now.map((n) => ({ ...waiting.find((i) => i.id === n.id)!, ...n }));
}

/** What a guest will be asked for later, by day: for their own page. */
export async function paymentsAhead(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<Array<{ dueOn: string; amountMinor: number }>> {
  const rules = new DrizzlePaymentRuleRepository(tx, orgId);
  const schedule = await rules.listSchedule(bookingId);
  if (!schedule.some((i) => i.state === "scheduled")) return [];
  const bill = await rules.billOf(bookingId);
  const today = deps.clock.today(bill?.timezone ?? "UTC").toString();
  return bill
    ? instalmentsNow(deps, schedule, bill).filter((i) => i.amountMinor > 0 && i.dueOn > today)
    : [];
}

/**
 * Brings the instalments of a stay up to date with its bill and its dates (spec 10 §10.4b): after
 * the stay changed, and before any of them is asked for. A cancelled stay has none left.
 */
export async function refreshInstalments(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<ScheduledPayment[]> {
  const rules = new DrizzlePaymentRuleRepository(tx, orgId);
  const schedule = await rules.listSchedule(bookingId);
  if (!schedule.some((i) => i.state === "scheduled")) return [];
  const bill = await rules.billOf(bookingId);
  if (!bill || bill.cancelled) {
    await rules.cancelSchedule(bookingId);
    return [];
  }
  const now = instalmentsNow(deps, schedule, bill);
  for (const i of now) {
    const was = schedule.find((x) => x.id === i.id)!;
    if (was.dueOn !== i.dueOn || was.amountMinor !== i.amountMinor)
      await rules.moveInstalment(i.id, i);
  }
  return now;
}

/** Consumer of booking.revision_applied: a stay with other dates or another price owes otherwise. */
export async function followBill(
  deps: { db: Db; clock: Clock },
  event: DomainEvent,
): Promise<void> {
  const { bookingId } = event.payload as { bookingId?: string };
  if (bookingId)
    await asSystem(deps.db, event.orgId, (tx) =>
      refreshInstalments(deps, tx, event.orgId, bookingId),
    );
}
