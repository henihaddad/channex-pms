import {
  briefDue,
  briefIsEmpty,
  clockIn,
  dayIn,
  LocalDate,
  PUT_RIGHT_BY,
  type Brief,
  type BriefClean,
  type BriefNeed,
  type BriefStay,
  type Clock,
  type Crypto,
} from "@pms/core";
import {
  asSystem,
  briefReaders,
  DrizzleAnalyticsRepository,
  DrizzleBriefRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  withoutTenant,
  type BriefReader,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { checkInStates, registrations } from "./check-in.js";
import { homeName } from "./cleaning.js";
import { notifyTeam } from "./notifications.js";
import { quotesOnTheirLastDay } from "./stay-quotes.js";

export interface BriefDeps {
  clock: Clock;
  crypto: Crypto;
}

/** Nobody reads further back than a week in the morning. */
const LOOK_BACK_DAYS = 7;

/**
 * What a day looks like for one person (spec 11 §11.2a), with nothing in it that they could not
 * see in the console. The counts come from where the Today page has them, so the mail and the
 * page never disagree.
 */
export async function briefFor(
  deps: BriefDeps,
  tx: Tx,
  orgId: string,
  reader: {
    userId: string;
    /** Their day, and since when things are new to them. */
    day: string;
    since: string;
    timezone: string;
  },
): Promise<Brief | null> {
  const nowIso = deps.clock.now().toString();
  const repo = new DrizzleBriefRepository(tx, orgId);
  const may = await repo.may(reader.userId, nowIso);
  if (!may.has("report:read")) return null;
  const { day, since } = reader;
  const books = may.has("booking:read");
  const cleaning = may.has("turnover:read");
  const money = may.has("folio:read");

  const moving = books ? await repo.stays(day) : [];
  const forms = await checkInStates(
    deps,
    tx,
    orgId,
    moving.flatMap((s) => (s.arriving && s.bookingId ? [s.bookingId] : [])),
  );
  // somebody nobody asked has not forgotten anything, unless their door code waits for it
  const formOpen = (bookingId: string | null): boolean => {
    const form = bookingId === null ? undefined : forms.get(bookingId);
    return form?.open === true && (form.linkSentAt !== null || form.held);
  };
  const stays = (arriving: boolean): BriefStay[] =>
    moving
      .filter((s) => s.arriving === arriving)
      .map((s) => ({
        home: s.home,
        guests: s.guests,
        nights: s.nights,
        channel: s.channel,
        at: s.at,
        formOpen: arriving && formOpen(s.bookingId),
        dueMinor: money ? Math.max(0, s.dueMinor) : 0,
        currency: s.currency ?? "EUR",
        path: s.bookingId
          ? `/reservations/${s.bookingId}`
          : `/channels/calendars/${s.linkId ?? ""}`,
      }));

  const tomorrow = LocalDate.parse(day).plusDays(1).toString();
  const nobody = cleaning ? await repo.nobodyCleans(day, tomorrow) : null;
  const tasks = cleaning ? await new DrizzleOperationsRepository(tx, orgId).tasksOn(day) : [];
  const asked = nobody !== null || tasks.some((t) => t.assigneeId !== null || t.crewId !== null);
  const cleans = tasks
    .filter((t) => !["done", "inspected", "cancelled"].includes(t.state))
    .map((t): BriefClean => ({
      home: homeName({ ...t, oneUnit: t.unitName === t.propertyTitle }),
      from: t.windowFrom,
      to: t.windowTo >= "23:00" ? null : t.windowTo,
      by: t.assigneeName,
      asked: asked && t.crewId === null,
      path: `/operations/cleans/${t.id}`,
    }));

  return {
    day,
    since: dayIn(since, reader.timezone),
    needs: await needsOf(deps, tx, orgId, { ...reader, nowIso, may, nobody }),
    arrivals: stays(true),
    departures: stays(false),
    cleans,
    booked: books
      ? (await repo.booked(since)).map((b) => (money ? b : { ...b, totalMinor: null }))
      : [],
    done: money ? await repo.done(since) : { ...(await repo.done(since)), paid: [] },
  };
}

/** What waits for a person, in the order of the Today page. */
async function needsOf(
  deps: BriefDeps,
  tx: Tx,
  orgId: string,
  r: {
    userId: string;
    day: string;
    timezone: string;
    nowIso: string;
    may: ReadonlySet<string>;
    nobody: Awaited<ReturnType<DrizzleBriefRepository["nobodyCleans"]>>;
  },
): Promise<BriefNeed[]> {
  const needs: BriefNeed[] = [];
  const add = (need: BriefNeed): void => {
    if (need.n > 0 && PUT_RIGHT_BY[need.kind].some((right) => r.may.has(right))) needs.push(need);
  };
  const analytics = new DrizzleAnalyticsRepository(tx, orgId);
  const queue = await analytics.actionQueue(r.day);
  const about = await analytics.todayDetails(r.day, null);
  const alerts = await rawRows<{ type: string; key: string; home: string; site: string | null }>(
    tx,
    sql`select a.type, a.key, p.title as home, l.name as site from alert a join property p on p.id = a.property_id
          left join calendar_link l on a.type = 'calendar_unreadable' and l.id::text = a.key
        where a.state = 'open' and a.type in ('double_booking', 'calendar_unreadable') order by a.key, a.id limit 100`,
  );
  if (r.may.has("booking:read")) {
    const doubles = alerts.filter((a) => a.type === "double_booking");
    const [first] = doubles;
    if (first)
      add({
        kind: "double_booking",
        n: doubles.length,
        home: first.home,
        // the key starts with the first night both of them want (core `doubleBookings`)
        day: first.key.slice(0, 10),
        path: "/reservations/double-bookings",
      });
    const requests = await new DrizzleMessagingRepository(tx, orgId, deps.crypto).requestsWaiting(
      r.nowIso,
    );
    const [asked] = requests;
    if (asked) {
      const by = asked.respondBy ? new Date(asked.respondBy).toISOString() : null;
      add({
        kind: "request",
        n: requests.length,
        home: asked.propertyTitle,
        ...(by ? { day: dayIn(by, r.timezone), at: clockIn(by, r.timezone) } : {}),
        path: "/reservations/requests",
      });
    }
    if (about.unmapped)
      add({
        kind: "unmapped",
        n: queue.unmapped,
        home: about.unmapped.propertyTitle,
        day: about.unmapped.arrivalDate,
        ...(about.unmapped.channel ? { site: about.unmapped.channel } : {}),
        path: "/reservations/unmapped",
      });
  }
  if (r.may.has("message:read")) {
    const inbox = await new DrizzleMessagingRepository(tx, orgId, deps.crypto).counts(
      r.userId,
      r.nowIso,
    );
    add({
      kind: "waiting",
      n: inbox.needsReply,
      ...(inbox.breaching > 0 ? { late: inbox.breaching } : {}),
      path: "/inbox",
    });
  }
  if (r.may.has("booking:read")) {
    const quotes = await quotesOnTheirLastDay(deps, tx, orgId);
    const [first] = quotes;
    if (first)
      add({
        kind: "quote",
        n: quotes.length,
        home: first.multiUnit ? `${first.property} · ${first.roomType}` : first.property,
        path: quotes.length === 1 ? `/reservations/quotes/${first.id}` : "/reservations/quotes",
      });
  }
  if (r.nobody)
    add({
      kind: "clean",
      n: r.nobody.n,
      home: r.nobody.home,
      day: r.nobody.date,
      path: r.nobody.n === 1 ? `/operations/cleans/${r.nobody.taskId}` : "/operations",
    });
  if (r.may.has("booking:read")) {
    if (about.unassigned)
      add({
        kind: "room",
        n: queue.unassignedArrivals,
        home: about.unassigned.propertyTitle,
        day: about.unassigned.arrivalDate,
        path: "/reservations?view=unassigned",
      });
    const due = (await registrations(deps, tx, orgId))
      .flatMap((u) => u.stays)
      .filter(
        ({ filing }) =>
          filing.state === "late" ||
          (["answers", "open", "changed"].includes(filing.state) &&
            filing.window !== null &&
            dayIn(filing.window.due, r.timezone) <= r.day),
      );
    add({
      kind: "registration",
      n: due.length,
      ...(due[0] ? { home: due[0].checkIn.row.propertyTitle } : {}),
      path: "/reservations/check-in",
    });
  }
  if (r.may.has("payout:read"))
    add({ kind: "payout", n: about.failedPayouts.count, path: "/owners/payouts" });
  if (r.may.has("statement:read"))
    add({ kind: "statement", n: about.statementsToReview.count, path: "/owners/statements" });
  if (r.may.has("channel:read")) {
    add({ kind: "sync", n: queue.failedCells + queue.conflictedCells, path: "/sync-health" });
    const unread = alerts.filter((a) => a.type === "calendar_unreadable" && a.site !== null);
    const [first] = unread;
    if (first?.site)
      add({
        kind: "calendar",
        n: unread.length,
        home: first.home,
        site: first.site,
        path: unread.length === 1 ? `/channels/calendars/${first.key}` : "/channels/calendars",
      });
  }
  return needs;
}

/** Since when something is new to a reader: since their last brief, or for a day. */
export function newSince(
  reader: Pick<BriefReader, "madeFor" | "hour" | "timezone">,
  clock: Clock,
): string {
  const now = clock.now();
  const yesterday = now.subtract({ hours: 24 });
  if (reader.madeFor === null) return yesterday.toString();
  const last = now
    .toZonedDateTimeISO(reader.timezone)
    .toPlainDate()
    .until(reader.madeFor, { largestUnit: "days" }).days;
  const days = Math.min(LOOK_BACK_DAYS, Math.max(1, -last));
  return now.subtract({ hours: 24 * days }).toString();
}

/** Queues one brief for its reader; the mail goes out like any other notice (spec 09 §9.12). */
export async function queueBrief(
  tx: Tx,
  orgId: string,
  userId: string,
  brief: Brief,
  at: { nowIso: string; dedupeKey: string },
): Promise<void> {
  await notifyTeam(tx, orgId, at.nowIso, {
    kind: "morning_brief",
    to: userId,
    params: { brief: JSON.stringify(brief) },
    path: "/",
    dedupeKey: at.dedupeKey,
  });
}

/** Every quarter of an hour: whose morning it is, and whether there is anything to tell them. */
export async function sendBriefs(
  deps: BriefDeps & { db: Db; log: Logger },
): Promise<{ sent: number; quiet: number }> {
  const nowIso = deps.clock.now().toString();
  const readers = await withoutTenant(deps.db, briefReaders);
  const made = { sent: 0, quiet: 0 };
  for (const reader of readers) {
    const day = briefDue(reader, reader.madeFor, nowIso);
    if (day === null) continue;
    const { orgId, userId, timezone } = reader;
    try {
      const sent = await asSystem(deps.db, orgId, async (tx) => {
        if (!(await new DrizzleBriefRepository(tx, orgId).take(userId, day))) return null;
        const since = newSince(reader, deps.clock);
        const brief = await briefFor(deps, tx, orgId, { userId, day, since, timezone });
        if (brief === null || briefIsEmpty(brief)) return false;
        await queueBrief(tx, orgId, userId, brief, { nowIso, dedupeKey: `${userId}:${day}` });
        return true;
      });
      if (sent !== null) made[sent ? "sent" : "quiet"]++;
    } catch (err) {
      // one house in disorder does not keep the others from their morning
      deps.log.error({ err, orgId, userId }, "brief.failed");
    }
  }
  return made;
}
