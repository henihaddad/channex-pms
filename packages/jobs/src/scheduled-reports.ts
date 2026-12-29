import {
  consoleAccess,
  isReportKey,
  mailingDue,
  periodRange,
  reportMail,
  REPORTS,
  stateHere,
  TransientError,
  withoutEnding,
  type Id,
  type Mailer,
  type ReportKey,
  type TenantState,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleIdentityRepository,
  evaluated,
  overTheWhole,
  portfolioZone,
  rawRows,
  sql,
  withoutTenant,
  type ReportScheduleRow,
  type Tx,
} from "@pms/db";
import { organizationVoice } from "./account-mail.js";
import type { AnalyticsDeps } from "./analytics.js";
import { eachOrg } from "./each-org.js";
import { reportFile, type ReportFile } from "./report-files.js";
import { runReport } from "./reports.js";

export interface ReportMailDeps extends AnalyticsDeps {
  /** Where people open the console: a mailed report leads to the same report there. */
  appUrl: string;
  /** Whether this installation sells plans: only there does an account close by itself. */
  hosted: boolean;
}

/** What one address gets; the address itself is the only thing that differs. */
interface Letter {
  schedule: ReportScheduleRow;
  mail: Omit<Parameters<Mailer["send"]>[0], "to">;
}

/**
 * What the person who set a schedule up may still do. It says what they may see and no more: a
 * colleague who left, or who no longer works with money, does not go on sending it.
 */
async function rightsOf(
  tx: Tx,
  orgId: string,
  schedule: ReportScheduleRow,
  key: ReportKey,
  now: string,
): Promise<{ send: boolean; names: boolean }> {
  if (!schedule.createdBy) return { send: false, names: false };
  const grants = await new DrizzleIdentityRepository(tx).listGrantsForSubject(
    "user",
    schedule.createdBy as Id,
  );
  const may = overTheWhole(evaluated(grants), orgId, now);
  return {
    send: may("export:execute") && may(REPORTS[key].permission),
    names: may("booking:read_pii"),
  };
}

const dataUri = (file: ReportFile): string =>
  `data:${file.type.replace(/;.*$/, "")};base64,${Buffer.from(file.content).toString("base64")}`;

/** The letters of one organization whose morning has come, written and ready to go. */
async function lettersFor(deps: ReportMailDeps, tx: Tx, orgId: string): Promise<Letter[]> {
  const [org] = await rawRows<{ state: TenantState }>(
    tx,
    sql`select state from organization where id = ${orgId}`,
  );
  // spec 12 §12.3: when the console is closed, so is what it sends
  if (!org || consoleAccess(stateHere(org.state, deps.hosted)) !== "full") return [];
  const repo = new DrizzleAnalyticsRepository(tx, orgId);
  const now = deps.clock.now();
  const listings = new Map(
    (
      await rawRows<{ id: string; title: string; timezone: string }>(
        tx,
        sql`select id, title, timezone from property where org_id = ${orgId}`,
      )
    ).map((p) => [p.id, p]),
  );
  const zone = await portfolioZone(tx, orgId);
  const { brand } = await organizationVoice(tx, orgId);
  const console = `${withoutEnding(deps.appUrl, "/")}/reports`;
  const letters: Letter[] = [];
  for (const schedule of await repo.schedules()) {
    if (!schedule.enabled) continue;
    const place = schedule.filters.propertyId
      ? listings.get(schedule.filters.propertyId)
      : undefined;
    const timeZone = place?.timezone ?? zone;
    const { cadence, language } = schedule;
    const day = mailingDue(
      cadence,
      Date.parse(schedule.lastSentAt ?? schedule.createdAt),
      now.epochMilliseconds,
      timeZone,
    );
    if (!day) continue;
    const key = schedule.reportKey;
    const rights = isReportKey(key)
      ? await rightsOf(tx, orgId, schedule, key, now.toString())
      : null;
    if (!isReportKey(key) || !rights?.send) {
      await repo.stopSchedule(schedule.id);
      deps.log.warn({ orgId, scheduleId: schedule.id }, "reports.scheduled.stopped");
      continue;
    }
    const period = periodRange(REPORTS[key].mailed[cadence], day);
    const today = deps.clock.today(timeZone);
    const table = await runReport(tx, orgId, deps.crypto, {
      key,
      period,
      propertyId: place?.id ?? null,
      today,
      names: rights.names,
    });
    const property = place?.title ?? null;
    const file = reportFile(table, schedule.format, language, {
      period,
      property,
      madeOn: today.toString(),
    });
    const address = new URLSearchParams({
      from: period.start.toString(),
      to: period.end.minusDays(1).toString(),
      ...(place ? { property: place.id } : {}),
    });
    letters.push({
      schedule,
      mail: {
        template: "scheduled_report",
        locale: language,
        params: {
          ...reportMail(table, language, { period, property, cadence, name: schedule.name }),
          brand,
          url: `${console}/${key}?${address.toString()}`,
          change: `${console}#mails`,
          filename: withoutEnding(file.name, `.${schedule.format}`),
          attachment: dataUri(file),
        },
      },
    });
  }
  return letters;
}

/** To every address of a schedule; how many letters are on their way, and whether to try again. */
async function sendTo(
  deps: ReportMailDeps,
  orgId: string,
  { schedule, mail }: Letter,
): Promise<{ away: number; again: boolean }> {
  let away = 0;
  let again = false;
  for (const to of schedule.recipients)
    try {
      await deps.mailer.send({ ...mail, to });
      away++;
    } catch (err) {
      if (err instanceof TransientError) again = true;
      deps.log.warn(
        { orgId, scheduleId: schedule.id, err: err instanceof Error ? err.message : String(err) },
        "report.mail.failed",
      );
    }
  return { away, again };
}

/**
 * Reports by mail (spec 11 §11.3): what people asked for every morning, every Monday or on the 1st,
 * at six where their listings are. It is written in one transaction and sent after it, so that a
 * slow mail server holds nothing up. One address nobody can reach keeps neither the others nor the
 * next customer waiting; a mail service that was away has the whole report again an hour later.
 */
export async function sendScheduledReports(deps: ReportMailDeps, orgId?: string): Promise<number> {
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ id: string }>(
            tx,
            sql`select distinct org_id as id from report_schedule where enabled`,
          ),
        )
      ).map((r) => r.id);
  let sent = 0;
  await eachOrg(deps.log, "reports.scheduled", orgs, async (org) => {
    for (const letter of await asSystem(deps.db, org, (tx) => lettersFor(deps, tx, org))) {
      const { away, again } = await sendTo(deps, org, letter);
      if (away === 0 && again) continue;
      await asSystem(deps.db, org, (tx) =>
        new DrizzleAnalyticsRepository(tx, org).markScheduleSent(
          letter.schedule.id,
          deps.clock.now().toString(),
        ),
      );
      sent++;
    }
  });
  return sent;
}
