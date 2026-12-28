import {
  Id,
  openReports,
  ThrottleError,
  TransientError,
  type BookingReport,
  type ChannelReportKind,
  type ChannelReportState,
  type Clock,
  type ConnectivityProvider,
  type DomainEvent,
} from "@pms/core";
import { asSystem, DrizzleChannelReportRepository, enqueueOutbox, type Db, type Tx } from "@pms/db";
import type { Logger } from "@pms/runtime";

/**
 * Telling Booking.com that a guest never came or that their card does not work (spec 08 §8.4).
 * It is written down with whatever goes with it, sent once that is committed, and the answer is
 * kept: a report that was refused says why, and can be sent again.
 */

/** A channel that cannot be reached is tried for this long (the queue spaces its tries out over it). */
const GIVE_UP_AFTER_MS = 30 * 60_000;

/** Say it, if the channel takes it now; false when it does not, or was told already. */
export async function tellChannel(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  r: { bookingId: string; kind: ChannelReportKind; waivedFees?: boolean; by: string },
): Promise<boolean> {
  const repo = new DrizzleChannelReportRepository(tx, orgId);
  const stay = await repo.stay(r.bookingId);
  if (!stay) return false;
  const now = deps.clock.now();
  const open = openReports(stay, now);
  const may = {
    no_show: open.noShow && stay.absent,
    invalid_card: open.invalidCard,
    cancel_invalid_card: open.cancelForCard?.open === true,
  }[r.kind];
  const id = may
    ? await repo.add({ ...r, waivedFees: r.waivedFees === true, at: now.toString() })
    : null;
  if (!id) return false;
  await enqueueOutbox(tx, {
    type: "channel.report",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: r.bookingId as Id },
    payload: { reportId: id },
    occurredAt: now.toString(),
    dedupeKey: `channel.report:${id}`,
  });
  return true;
}

export interface ReportDeps {
  db: Db;
  provider: ConnectivityProvider;
  clock: Clock;
  log: Logger;
}

/** Consumer of `channel.report`: one call to the channel, outside any transaction. */
export async function sendChannelReport(
  deps: ReportDeps,
  event: DomainEvent,
): Promise<{ state: ChannelReportState | "gone"; error?: string }> {
  const { reportId } = event.payload as { reportId: string };
  const r = await asSystem(deps.db, event.orgId, (tx) =>
    new DrizzleChannelReportRepository(tx, event.orgId).unsent(reportId),
  );
  if (!r) return { state: "gone" };
  const report: BookingReport =
    r.kind === "no_show" ? { kind: "no_show", waivedFees: r.waivedFees } : { kind: r.kind };
  let error: string | null = null;
  try {
    await deps.provider.reportBooking({ id: r.remoteId }, report, {
      dedupeKey: event.dedupeKey,
      requestId: Id.next(),
    });
  } catch (e) {
    const passing = e instanceof TransientError || e instanceof ThrottleError;
    const age = deps.clock.now().epochMilliseconds - Date.parse(r.reportedAt);
    if (passing && age < GIVE_UP_AFTER_MS) throw e;
    error = passing ? "unreachable" : why(e);
    deps.log.warn({ orgId: event.orgId, reportId, kind: r.kind, error }, "channel.report.refused");
  }
  const state = error === null ? "accepted" : "refused";
  await asSystem(deps.db, event.orgId, (tx) =>
    new DrizzleChannelReportRepository(tx, event.orgId).settle(
      reportId,
      state,
      deps.clock.now().toString(),
      error,
    ),
  );
  return { state, ...(error === null ? {} : { error }) };
}

/** A refusal screens have words for, or what the channel said. */
function why(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/method[ _]not[ _]supported/i.test(text)) return "not_supported";
  if (/not[ _]found/i.test(text)) return "not_found";
  return text.replace(/^bookings\.\w+: /, "").slice(0, 300);
}
