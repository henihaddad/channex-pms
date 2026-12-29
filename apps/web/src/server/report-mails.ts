import {
  accountLanguage,
  isReportKey,
  nextMailing,
  REPORTS,
  reportWords,
  type AccountLanguage,
  type Cadence,
  type ReportKey,
} from "@pms/core";
import type { ReportFormat } from "@pms/jobs";
import { analytics } from "./analytics";
import { container } from "./container";
import { notFound } from "./errors";
import { portfolioZone } from "./portfolio-day";
import { listings, mayRead, placeOf, type Place } from "./reports";
import type { ActorCtx } from "./with-permission";

/** Reports that go out by themselves (spec 11 §11.3; personas: portfolio manager, bookkeeper). */

/** What somebody sets up, and what an undo sets up again as it was. */
export interface NewMail {
  report: ReportKey;
  propertyId: string | null;
  recipients: string[];
  cadence: Cadence;
  format: ReportFormat;
  /** Only what somebody called it once; without it the report's own name stands. */
  name?: string | undefined;
  /** The language it is written in: that of whoever sets it up. */
  language?: AccountLanguage | undefined;
  /** False when whoever set it up may no longer send it: it waits for somebody who may. */
  enabled?: boolean | undefined;
}

export interface MailedReport extends Required<NewMail> {
  id: string;
  /** What somebody called it, or the report's own name in the reader's language. */
  title: string;
  property: string | null;
  /** The day the next one goes out. */
  next: string;
}

const now = async (): Promise<number> => (await container()).clock.now().epochMilliseconds;

/** The mails of the reports this reader may read, of one report or of all. */
export async function mailedReports(ctx: ActorCtx, only?: ReportKey): Promise<MailedReport[]> {
  const rows = (await analytics(ctx).schedules()).flatMap((s) => {
    const key = s.reportKey;
    return isReportKey(key) && mayRead(ctx, key) && (!only || key === only) ? [{ ...s, key }] : [];
  });
  if (rows.length === 0) return [];
  const { reports } = reportWords(accountLanguage(ctx.locale));
  const places = new Map((await listings(ctx)).map((p) => [p.id, p]));
  const zone = await portfolioZone(ctx);
  const at = await now();
  return rows.map(({ key, ...s }) => {
    const propertyId = s.filters.propertyId ?? null;
    const place = propertyId ? places.get(propertyId) : undefined;
    return {
      id: s.id,
      report: key,
      name: s.name,
      title: s.name || reports[key].name,
      propertyId,
      property: place?.title ?? null,
      cadence: s.cadence,
      recipients: s.recipients,
      format: s.format,
      language: s.language,
      enabled: s.enabled,
      next: nextMailing(s.cadence, at, place?.timezone ?? zone).toString(),
    };
  });
}

/** What a mail set up now would hold, and the day the first one goes out. */
export interface FirstMail {
  covers: string;
  day: string;
}

export async function firstMails(
  ctx: ActorCtx,
  key: ReportKey,
  { zone }: Place,
): Promise<Record<Cadence, FirstMail>> {
  const { periods } = reportWords(accountLanguage(ctx.locale));
  const at = await now();
  const first = (cadence: Cadence): FirstMail => ({
    covers: periods[REPORTS[key].mailed[cadence]],
    day: nextMailing(cadence, at, zone).toString(),
  });
  return { daily: first("daily"), weekly: first("weekly"), monthly: first("monthly") };
}

/** Its id; null when the same report already goes to all of them like this. */
export async function setUpMail(ctx: ActorCtx, m: NewMail): Promise<string | null> {
  if (!mayRead(ctx, m.report)) throw notFound();
  await placeOf(ctx, m.propertyId);
  const repo = analytics(ctx);
  const twice = (await repo.schedules()).some(
    (s) =>
      s.enabled &&
      s.reportKey === m.report &&
      s.cadence === m.cadence &&
      s.format === m.format &&
      (s.filters.propertyId ?? null) === m.propertyId &&
      m.recipients.every((a) => s.recipients.includes(a)),
  );
  if (twice) return null;
  return repo.saveSchedule({
    reportKey: m.report,
    name: m.name ?? "",
    filters: m.propertyId ? { propertyId: m.propertyId } : {},
    recipients: m.recipients,
    cadence: m.cadence,
    format: m.format,
    language: m.language ?? accountLanguage(ctx.locale),
    enabled: m.enabled ?? true,
    createdBy: ctx.userId,
    createdAt: (await container()).clock.now().toString(),
  });
}

/** Only a mail of a report this person may read is theirs to stop, or to start again. */
async function known(ctx: ActorCtx, id: string): Promise<string> {
  const mail = (await analytics(ctx).schedules()).find((s) => s.id === id);
  if (!mail || !isReportKey(mail.reportKey) || !mayRead(ctx, mail.reportKey)) throw notFound();
  return id;
}

export const stopMail = async (ctx: ActorCtx, id: string): Promise<void> =>
  analytics(ctx).deleteSchedule(await known(ctx, id));

/** Whoever starts it again answers for what it says from now on. */
export const resumeMail = async (ctx: ActorCtx, id: string): Promise<void> =>
  analytics(ctx).resumeSchedule(await known(ctx, id), ctx.userId);
