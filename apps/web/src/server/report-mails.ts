import { getTranslations } from "next-intl/server";
import {
  CADENCES,
  isReportKey,
  nextMailing,
  reportLanguage,
  REPORTS,
  reportWords,
  type Cadence,
  type LocalDate,
  type ReportKey,
} from "@pms/core";
import { isReportFormat, type ReportFormat } from "@pms/jobs";
import { dayInText } from "@/lib/format";
import { addressesIn } from "@/lib/mail-addresses";
import { analytics } from "./analytics";
import { container } from "./container";
import { notFound } from "./errors";
import { textOf } from "./fields";
import { portfolioDay } from "./portfolio-day";
import { listings, mayRead, placeOf, type Place } from "./reports";
import type { ActorCtx } from "./with-permission";

/** Reports that go out by themselves (spec 11 §11.3; personas: portfolio manager, bookkeeper). */

export interface MailedReport {
  id: string;
  key: ReportKey;
  /** What somebody called it; most have only the report's own name. */
  name: string;
  property: string | null;
  cadence: Cadence;
  recipients: string[];
  format: ReportFormat;
  /** False when whoever set it up may no longer send it: it waits for somebody who may. */
  enabled: boolean;
  next: LocalDate;
}

const nowMs = async (): Promise<number> => (await container()).clock.now().epochMilliseconds;

/** The mails of the reports this reader may read, of one report or of all. */
export async function mailedReports(ctx: ActorCtx, only?: ReportKey): Promise<MailedReport[]> {
  const rows = (await analytics(ctx).schedules()).flatMap((s) => {
    const key = s.reportKey;
    return isReportKey(key) && mayRead(ctx, key) && (!only || key === only) ? [{ ...s, key }] : [];
  });
  if (rows.length === 0) return [];
  const places = new Map((await listings(ctx)).map((p) => [p.id, p]));
  const { timezone } = await portfolioDay(ctx);
  const now = await nowMs();
  return rows.map((s) => {
    const place = s.filters.propertyId ? places.get(s.filters.propertyId) : undefined;
    const cadence = s.cadence as Cadence;
    return {
      id: s.id,
      key: s.key,
      name: s.name,
      property: place?.title ?? null,
      cadence,
      recipients: s.recipients,
      format: s.format as ReportFormat,
      enabled: s.enabled,
      next: nextMailing(cadence, now, place?.timezone ?? timezone),
    };
  });
}

/** For each cadence, what a mail set up now would hold and when the first one goes out. */
export async function mailPromises(
  ctx: ActorCtx,
  key: ReportKey,
  place: Place,
): Promise<Record<Cadence, string>> {
  const say = await getTranslations({ locale: ctx.locale, namespace: "reports.mail" });
  const { periods } = reportWords(reportLanguage(ctx.locale));
  const now = await nowMs();
  return Object.fromEntries(
    CADENCES.map((cadence) => {
      const day = nextMailing(cadence, now, place.timezone).toString();
      const covers = say("covers", {
        period: periods[REPORTS[key].mailed[cadence]],
        day: dayInText(day, ctx.locale),
      });
      return [
        cadence,
        place.property ? `${covers} ${say("only", { property: place.property.title })}` : covers,
      ];
    }),
  ) as Record<Cadence, string>;
}

/** One sentence, good or bad. */
export interface MailAnswer {
  ok?: string;
  error?: string;
}
/** More people than this read a mailing list. */
const MOST_ADDRESSES = 20;

export async function setUpMail(ctx: ActorCtx, fd: FormData): Promise<MailAnswer> {
  const key = textOf(fd, "report");
  if (!isReportKey(key) || !mayRead(ctx, key)) throw notFound();
  const say = await getTranslations({ locale: ctx.locale, namespace: "reports.mail" });
  const { good, refused } = addressesIn(textOf(fd, "to"));
  if (refused.length > 0) return { error: say("refused", { list: refused.join(", ") }) };
  if (good.length === 0) return { error: say("nobody") };
  if (good.length > MOST_ADDRESSES) return { error: say("tooMany", { n: MOST_ADDRESSES }) };
  const asked = textOf(fd, "format");
  const mail = {
    reportKey: key,
    filters: fd.get("property") ? { propertyId: textOf(fd, "property") } : {},
    recipients: good,
    cadence: CADENCES.find((c) => c === textOf(fd, "cadence")) ?? "weekly",
    format: isReportFormat(asked) ? asked : "xlsx",
  };
  const place = await placeOf(ctx, mail.filters.propertyId ?? null);
  const repo = analytics(ctx);
  const twice = (await repo.schedules()).some(
    (s) =>
      s.enabled &&
      s.reportKey === key &&
      s.cadence === mail.cadence &&
      s.format === mail.format &&
      (s.filters.propertyId ?? null) === (mail.filters.propertyId ?? null) &&
      good.every((a) => s.recipients.includes(a)),
  );
  if (twice) return { error: say("already") };
  await repo.saveSchedule({
    ...mail,
    // without a name of its own it is called what the report is called, in every language
    name: "",
    language: reportLanguage(ctx.locale),
    createdBy: ctx.userId,
    createdAt: (await container()).clock.now().toString(),
  });
  const first = nextMailing(mail.cadence, await nowMs(), place.timezone);
  return { ok: say("saved", { day: dayInText(first.toString(), ctx.locale) }) };
}

/** The mail a form names, if it is of a report this person may read. */
async function named(ctx: ActorCtx, fd: FormData): Promise<string> {
  const id = textOf(fd, "id");
  if (!(await mailedReports(ctx)).some((m) => m.id === id)) throw notFound();
  return id;
}

export const stopMail = async (ctx: ActorCtx, fd: FormData): Promise<void> =>
  analytics(ctx).deleteSchedule(await named(ctx, fd));

/** Whoever starts it again answers for what it says from now on. */
export const resumeMail = async (ctx: ActorCtx, fd: FormData): Promise<void> =>
  analytics(ctx).resumeSchedule(await named(ctx, fd), ctx.userId);
