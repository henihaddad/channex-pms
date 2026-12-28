import {
  arrivalDayEnds,
  channelReminder,
  channelTalk,
  LocalDate,
  nextTryAt,
  otherCardBy,
  overtaken,
  ProviderError,
  readRefusal,
  remindersOf,
  ThrottleError,
  whyNotTell,
  type AlertType,
  type BookingReport,
  type ChannelTalk,
  type Clock,
  type ConnectivityProvider,
  type Crypto,
  type ReportState,
  type WhyNotTell,
} from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleChannelReportRepository,
  rawRows,
  sql,
  withoutTenant,
  type ChannelReportRow,
  type Db,
  type SoldStayRow,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { systemRunner, type TxRunner } from "./channels.js";
import { endAsBookingComWould } from "./sample/booking-com.js";
import { connectivityFor } from "./sample/sandbox.js";

export interface ChannelReportDeps {
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  /** The one this organization talks to. */
  provider: Pick<ConnectivityProvider, "reportBooking">;
}

export type AskResult = { ok: true; id: string } | { ok: false; why: WhyNotTell | "unknown_stay" };

/**
 * Writes down what the channel that sold a booking is to be told (spec 05 BK-13), in the transaction
 * of whoever presses the button. `tellChannel` then says it, once that is committed.
 */
export async function askChannel(
  deps: Pick<ChannelReportDeps, "clock">,
  tx: Tx,
  orgId: string,
  i: { bookingId: string; report: BookingReport; by: string | null },
): Promise<AskResult> {
  const reports = new DrizzleChannelReportRepository(tx, orgId);
  await reports.hold(i.bookingId);
  const [stay] = await reports.stays([i.bookingId]);
  if (!stay) return { ok: false, why: "unknown_stay" };
  const now = deps.clock.now();
  const said = await reports.of([i.bookingId]);
  const why = whyNotTell(i.report.kind, stay, said, now.epochMilliseconds);
  if (why) return { ok: false, why };
  return { ok: true, id: await reports.ask({ ...i, at: now.toString() }) };
}

/** What the channel that sold a booking knows about it, and what it can be told; null when it does not listen. */
export async function talkAbout(
  { clock }: Pick<ChannelReportDeps, "clock">,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<ChannelTalk<ChannelReportRow> | null> {
  const reports = new DrizzleChannelReportRepository(tx, orgId);
  const [stay] = await reports.stays([bookingId]);
  const now = clock.now().epochMilliseconds;
  return stay ? channelTalk(stay, await reports.of([bookingId]), now) : null;
}

/** What the channel answered. */
type Heard =
  | { kind: "told" }
  /** Its words. */
  | { kind: "refused"; answer: string }
  /** It was not said: the channel was busy, or did not know us. */
  | { kind: "unheard"; waitMs: number }
  /** Nobody knows whether it was. */
  | { kind: "no_answer" };

/** A try that dies without an answer is made again after this long. */
const LOST_AFTER_MS = 10 * 60_000;
const LONGEST_ANSWER = 300;
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Tells the channel, outside any transaction, and writes down what it answers. A channel that is
 * busy or does not answer is asked again (`sendChannelReports`) until it is too late for it. Null
 * when the report does not wait, or somebody else is just saying it.
 */
export async function tellChannel(
  deps: ChannelReportDeps,
  orgId: string,
  id: string,
  run: TxRunner,
): Promise<{ state: ReportState; answer: string | null } | null> {
  const start = deps.clock.now().epochMilliseconds;
  const due = await run(async (tx) => {
    const reports = new DrizzleChannelReportRepository(tx, orgId);
    const report = await reports.claim(id, iso(start), iso(start + LOST_AFTER_MS));
    if (!report) return null;
    const [stay] = await reports.stays([report.bookingId]);
    const over = overtaken(report, stay!, start);
    if (!over) return { report, stay: stay! };
    if (over === "told") await reports.told(id, { at: iso(start), otherCardBy: null });
    else await reports.close(id, { state: over, unsure: report.unsure });
    await watchChannelReports(tx, orgId, deps.clock);
    return { over };
  });
  if (!due) return null;
  if ("over" in due) return { state: due.over, answer: null };

  const heard = await say(deps, due.stay, due.report);
  const outcome = await run(async (tx) => {
    const said = await settle(deps, tx, orgId, due.stay, due.report, heard);
    await watchChannelReports(tx, orgId, deps.clock);
    return said;
  });
  deps.log.info({ orgId, reportId: id, kind: due.report.kind, ...outcome }, "channel_report.said");
  if (outcome.state === "told" && due.report.kind !== "invalid_card")
    await endAsBookingComWould(deps, orgId, due.report.bookingId, run);
  const answer = heard.kind === "refused" && outcome.state === "refused" ? heard.answer : null;
  return { state: outcome.state, answer };
}

async function say(
  deps: ChannelReportDeps,
  stay: SoldStayRow,
  r: ChannelReportRow,
): Promise<Heard> {
  const report: BookingReport =
    r.kind === "no_show" ? { kind: r.kind, waivedFees: r.waivedFees ?? false } : { kind: r.kind };
  const meta = { dedupeKey: r.id, requestId: `${r.id}:${String(r.attempts)}` };
  try {
    await deps.provider.reportBooking({ id: stay.channexBookingId }, report, meta);
    return { kind: "told" };
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    if (e.kind === "validation")
      // our own name for the call is of no use to whoever reads the answer
      return {
        kind: "refused",
        answer: e.message.replace(/^[a-z_.]+: /, "").slice(0, LONGEST_ANSWER),
      };
    if (["throttle", "auth", "authorization"].includes(e.kind)) {
      deps.log.warn({ reportId: r.id, problem: e.kind }, "channel_report.unheard");
      return {
        kind: "unheard",
        waitMs: e instanceof ThrottleError ? (e.retryAfterMs ?? 0) : 0,
      };
    }
    return { kind: "no_answer" };
  }
}

async function settle(
  deps: ChannelReportDeps,
  tx: Tx,
  orgId: string,
  stay: SoldStayRow,
  r: ChannelReportRow,
  heard: Heard,
): Promise<{ state: ReportState }> {
  const reports = new DrizzleChannelReportRepository(tx, orgId);
  const now = deps.clock.now().epochMilliseconds;
  const refusal = heard.kind === "refused" ? readRefusal(r.kind, heard.answer) : null;
  if (heard.kind === "told" || refusal === "known") {
    const by = r.kind === "invalid_card" ? iso(otherCardBy({ ...stay, toldAt: now })) : null;
    await reports.told(r.id, { at: iso(now), otherCardBy: by });
    return { state: "told" };
  }
  const later = nextTryAt(r.attempts, now);
  const again = async (at: number, unsure: boolean) => {
    await reports.again(r.id, { at: iso(at), unsure });
    return { state: "waiting" as const };
  };
  if (heard.kind === "no_answer") return again(later, true);
  if (heard.kind === "unheard") return again(Math.max(later, now + heard.waitMs), r.unsure);
  if (refusal === "again") return again(later, false);
  const dayOver = arrivalDayEnds(stay);
  if (refusal === "tomorrow" && now < dayOver) return again(dayOver, false);
  await reports.close(r.id, { state: "refused", answer: heard.answer, unsure: r.unsure });
  return { state: "refused" };
}

/** How many are said in one go; the rest five minutes later. */
const AT_ONCE = 50;

/** The job behind it: whatever still waits for an answer and is due for another try. */
export async function sendChannelReports(
  deps: ChannelReportDeps & { db: Db; provider: ConnectivityProvider },
): Promise<{ tried: number; told: number }> {
  const now = deps.clock.now().toString();
  const due = await withoutTenant(deps.db, (tx) =>
    rawRows<{ orgId: string; id: string }>(
      tx,
      sql`select org_id as "orgId", id from channel_report where state = 'waiting' and try_at <= ${now} order by try_at limit ${AT_ONCE}`,
    ),
  );
  let told = 0;
  for (const { orgId, id } of due) {
    const provider = await connectivityFor(deps.db, orgId, deps.provider);
    const said = await tellChannel(
      { ...deps, provider },
      orgId,
      id,
      systemRunner(deps.db, orgId),
    ).catch((e: unknown) => {
      deps.log.error({ err: e, orgId, reportId: id }, "channel_report.failed");
      return null;
    });
    if (said?.state === "told") told++;
  }
  return { tried: due.length, told };
}

const TYPES = [
  "no_show_not_told",
  "channel_not_told",
  "card_not_replaced",
] as const satisfies readonly AlertType[];
/** A channel is told nothing about a stay that ended longer ago than this. */
const WATCHED_DAYS = 10;

/**
 * Reminds the host of what a channel should know and does not (spec 11 §11.4), and closes what is
 * seen to. It runs with every change of a report and every hour, because most of it is a matter of
 * time. Who has closed such an alert has decided: it does not come back the next day.
 */
export async function watchChannelReports(
  tx: Tx,
  orgId: string,
  clock: Clock,
): Promise<{ raised: number; resolved: number }> {
  const reports = new DrizzleChannelReportRepository(tx, orgId);
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  const now = clock.now().epochMilliseconds;
  const today = LocalDate.at(iso(now), "UTC");
  const watched = await reports.toWatch(today.minusDays(WATCHED_DAYS).toString());
  if (watched.length === 0 && !(await alerts.hasLiveAlert(TYPES)))
    return { raised: 0, resolved: 0 };
  const said = await reports.of(watched);
  const live = (await reports.stays(watched)).flatMap((stay) =>
    remindersOf(
      stay,
      said.filter((r) => r.bookingId === stay.bookingId),
      now,
    ).map((reminder) => channelReminder({ ...stay, reminder })),
  );
  const decided = live.length > 0 ? await alerts.closedByPerson(TYPES) : new Set<string>();
  const raised = await alerts.raise(
    live.filter((a) => !decided.has(a.key)),
    today.toString(),
  );
  let resolved = 0;
  for (const type of TYPES)
    resolved += await alerts.resolveStale(
      type,
      live.filter((a) => a.type === type).map((a) => a.key),
    );
  return { raised, resolved };
}

/** After a change of a booking: whatever stands open about one of them may be settled by it. */
export async function settleChannelAlerts(tx: Tx, orgId: string, clock: Clock): Promise<void> {
  if (await new DrizzleAnalyticsRepository(tx, orgId).hasLiveAlert(TYPES))
    await watchChannelReports(tx, orgId, clock);
}
