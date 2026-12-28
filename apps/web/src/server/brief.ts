import { getLocale } from "next-intl/server";
import {
  BRIEF_HOURS,
  briefDue,
  briefIsEmpty,
  isTimeZone,
  LocalDate,
  NEW_BRIEF,
  nextBrief,
  type BriefSetting,
} from "@pms/core";
import { DrizzleBriefRepository, DrizzleIdentityRepository, type HomelessClean } from "@pms/db";
import { briefFor, queueBrief } from "@pms/jobs";
import { renderMail } from "@pms/runtime";
import { container } from "./container";
import { badRequest, notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * The morning brief of whoever is signed in (spec 11 §11.2a; personas: the owner-operator, the
 * property manager and the operations coordinator): when it comes, and what this morning's says.
 */
export interface BriefPage {
  setting: BriefSetting;
  /** The clock of the first listing: what the form offers beside the reader's own. */
  homeZone: string;
  /** The day the next one is made for; null while it is off. */
  next: { day: string; when: "later" | "today" | "soon" } | null;
  email: string;
  /** This morning's, exactly as it would arrive; null on a day without one (DAY-3). */
  mail: { subject: string; html: string } | null;
}

const repoOf = (ctx: ActorCtx) => new DrizzleBriefRepository(ctx.tx, ctx.orgId);

async function personOf(ctx: ActorCtx) {
  const person = await new DrizzleIdentityRepository(ctx.tx).findUserById(ctx.userId);
  if (!person) throw notFound();
  return person;
}

/** What the last day says to this person. Always a day long, so that the page reads the same all morning. */
async function todayFor(ctx: ActorCtx, timezone: string) {
  const c = await container();
  const now = c.clock.now();
  const day = now.toZonedDateTimeISO(timezone).toPlainDate().toString();
  const since = now.subtract({ hours: 24 }).toString();
  const brief = await briefFor(c, ctx.tx, ctx.orgId, { userId: ctx.userId, day, since, timezone });
  return { day, nowIso: now.toString(), brief: brief && !briefIsEmpty(brief) ? brief : null };
}

export async function briefPage(ctx: ActorCtx): Promise<BriefPage> {
  const [repo, c] = [repoOf(ctx), await container()];
  const person = await personOf(ctx);
  const saved = await repo.setting(ctx.userId);
  const homeZone = await repo.clockOfHomes();
  const { madeFor, ...setting } = saved ?? { ...NEW_BRIEF, timezone: homeZone, madeFor: null };
  const { day, nowIso, brief } = await todayFor(ctx, setting.timezone);
  const next = nextBrief(setting, madeFor, nowIso);
  const when = briefDue(setting, madeFor, nowIso) ? "soon" : next === day ? "today" : "later";
  return {
    setting,
    homeZone,
    next: next === null ? null : { day: next, when },
    email: person.email,
    mail: brief
      ? renderMail(
          {
            to: person.email,
            template: "morning_brief",
            // before the first one the language on the screen, because that is what saving keeps
            locale: saved ? person.locale : await getLocale(),
            params: { brief: JSON.stringify(brief) },
          },
          c.config.NEXT_PUBLIC_APP_URL,
        )
      : null,
  };
}

/** Mails to the team come in the language of the account, which is the one they read this in. */
export async function keepLanguage(ctx: ActorCtx): Promise<void> {
  const locale = await getLocale();
  if ((await personOf(ctx)).locale !== locale)
    await new DrizzleIdentityRepository(ctx.tx).updateUser(ctx.userId, { locale });
}

export async function saveBrief(ctx: ActorCtx, wanted: BriefSetting): Promise<void> {
  if (!(BRIEF_HOURS as readonly number[]).includes(wanted.hour)) throw badRequest("no such hour");
  if (!isTimeZone(wanted.timezone)) throw badRequest("no such time zone");
  await repoOf(ctx).save(ctx.userId, wanted);
  await keepLanguage(ctx);
}

/** This morning's now, to see that it arrives. Twice in a minute is once. */
export async function sendBriefNow(ctx: ActorCtx): Promise<{ to: string } | null> {
  const repo = repoOf(ctx);
  const timezone = (await repo.setting(ctx.userId))?.timezone ?? (await repo.clockOfHomes());
  const { brief, nowIso } = await todayFor(ctx, timezone);
  if (!brief) return null;
  await keepLanguage(ctx);
  await queueBrief(ctx.tx, ctx.orgId, ctx.userId, brief, {
    nowIso,
    dedupeKey: `${ctx.userId}:now:${nowIso.slice(0, 16)}`,
  });
  return { to: (await personOf(ctx)).email };
}

/** For the Today page: cleans of today and tomorrow that nobody is down for, beside its row for changeovers. */
export const cleansForNobody = (ctx: ActorCtx, today: string): Promise<HomelessClean | null> =>
  repoOf(ctx).nobodyCleans(today, LocalDate.parse(today).plusDays(1).toString(), {
    changeoversToday: false,
  });
