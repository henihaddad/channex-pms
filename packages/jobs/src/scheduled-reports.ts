import {
  consoleAccess,
  isReportKey,
  LocalDate,
  mailingDue,
  periodRange,
  reportLanguage,
  reportMail,
  REPORTS,
  type Cadence,
  type Id,
  type MailFile,
  type ReportKey,
  type ReportLanguage,
  type ReportMail,
  type TenantState,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzleIdentityRepository,
  mayEverywhere,
  portfolioZone,
  rawRows,
  sql,
  withoutTenant,
  type ReportScheduleRow,
  type Tx,
} from "@pms/db";
import type { AnalyticsDeps } from "./analytics.js";
import { reportFile, type ReportFormat } from "./report-files.js";
import { runReport } from "./reports.js";

type Schedule = ReportScheduleRow & { reportKey: ReportKey };
interface Letter {
  schedule: Schedule;
  mail: ReportMail;
  file: MailFile;
}

/**
 * What the person who set a schedule up may still do. It says what they may see and no more: a
 * colleague who left, or who no longer works with money, does not go on sending it.
 */
async function rightsOf(
  tx: Tx,
  orgId: string,
  s: Schedule,
  now: string,
): Promise<{ send: boolean; names: boolean }> {
  if (!s.createdBy) return { send: false, names: false };
  const grants = await new DrizzleIdentityRepository(tx).listGrantsForSubject(
    "user",
    s.createdBy as Id,
  );
  const may = (permission: Parameters<typeof mayEverywhere>[2]) =>
    mayEverywhere(grants, orgId, permission, now);
  return {
    send: may("export:execute") && may(REPORTS[s.reportKey].permission),
    names: may("booking:read_pii"),
  };
}

/** The letters of one organization whose morning has come, written and ready to go. */
async function lettersFor(deps: AnalyticsDeps, tx: Tx, orgId: string): Promise<Letter[]> {
  const [org] = await rawRows<{ name: string; state: TenantState }>(
    tx,
    sql`select name, state from organization where id = ${orgId}`,
  );
  // spec 12 §12.3: when the console is closed, so is what it sends
  if (!org || consoleAccess(org.state) !== "full") return [];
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
  const zone = await portfolioZone(tx);
  const letters: Letter[] = [];
  for (const s of await repo.schedules()) {
    if (!s.enabled) continue;
    const property = s.filters.propertyId ? listings.get(s.filters.propertyId) : undefined;
    const timeZone = property?.timezone ?? zone;
    const day = mailingDue(
      s.cadence as Cadence,
      Date.parse(s.lastSentAt ?? s.createdAt),
      now.epochMilliseconds,
      timeZone,
    );
    if (!day) continue;
    const key = s.reportKey;
    const mine = isReportKey(key) ? { ...s, reportKey: key } : null;
    const rights = mine ? await rightsOf(tx, orgId, mine, now.toString()) : null;
    if (!mine || !rights?.send) {
      await repo.stopSchedule(s.id);
      deps.log.warn({ orgId, scheduleId: s.id }, "reports.scheduled.stopped");
      continue;
    }
    const period = periodRange(REPORTS[mine.reportKey].mailed[s.cadence as Cadence], day);
    const table = await runReport(tx, orgId, deps.crypto, {
      key: mine.reportKey,
      period,
      propertyId: property?.id ?? null,
      today: LocalDate.at(now.toString(), timeZone),
      names: rights.names,
    });
    const language: ReportLanguage = reportLanguage(s.language);
    const title = property?.title ?? null;
    const last = period.end.minusDays(1).toString();
    const address = new URLSearchParams({
      from: period.start.toString(),
      to: last,
      ...(property ? { property: property.id } : {}),
    });
    letters.push({
      schedule: mine,
      mail: reportMail(table, language, {
        period,
        property: title,
        organization: org.name,
        cadence: s.cadence as Cadence,
        url: `${deps.appUrl ?? ""}/reports/${mine.reportKey}?${address.toString()}`,
      }),
      file: reportFile(table, s.format as ReportFormat, language, {
        period,
        property: title,
        madeOn: LocalDate.at(now.toString(), timeZone).toString(),
      }),
    });
  }
  return letters;
}

/**
 * Reports by mail (spec 11 §11.3): what people asked for every morning, every Monday or on the 1st,
 * at six where their listings are. It is written in one transaction and sent after it, so that a
 * slow mail server holds nothing up. A letter nobody could be sent goes out again an hour later.
 */
export async function sendScheduledReports(deps: AnalyticsDeps, orgId?: string): Promise<number> {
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
  for (const org of orgs)
    for (const letter of await asSystem(deps.db, org, (tx) => lettersFor(deps, tx, org))) {
      const { schedule, mail, file } = letter;
      const refused = [];
      for (const to of schedule.recipients)
        try {
          await deps.mailer.send({
            to,
            template: "scheduled_report",
            locale: schedule.language,
            params: { subject: mail.subject, text: mail.text },
            html: mail.html,
            files: [file],
          });
        } catch {
          refused.push(to);
        }
      if (refused.length > 0)
        deps.log.error(
          {
            orgId: org,
            scheduleId: schedule.id,
            refused: refused.length,
            of: schedule.recipients.length,
          },
          "reports.scheduled.refused",
        );
      if (refused.length === schedule.recipients.length) continue;
      await asSystem(deps.db, org, (tx) =>
        new DrizzleAnalyticsRepository(tx, org).markScheduleSent(
          schedule.id,
          deps.clock.now().toString(),
        ),
      );
      sent += 1;
    }
  return sent;
}
