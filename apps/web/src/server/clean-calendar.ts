import { getLocale, getTranslations } from "next-intl/server";
import { addressLine, cleansCalendar, CLEANS_AHEAD_DAYS, LocalDate } from "@pms/core";
import { cleaningJob, DrizzleOperationsRepository } from "@pms/db";
import { cleanWords } from "@/lib/clean-words";
import { placeName } from "@/lib/place";
import { container } from "./container";
import type { CurrentLink } from "./link";
import { pageBehind } from "./links";
import { portfolioToday } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/** Whoever writes a bill at the end of the month looks up what they cleaned in it. */
const DAYS_BACK = 45;

/**
 * Somebody's cleans for the calendar of their phone (CLN-6): as many as their page shows, and the
 * last weeks. How to get in and what the office wrote stay on the page, which each entry opens.
 */
export async function cleansFeed(ctx: ActorCtx, link: CurrentLink): Promise<string> {
  const [t, locale, page] = await Promise.all([
    getTranslations("cleaner"),
    getLocale(),
    pageBehind(link.key),
  ]);
  const { kind, next } = cleanWords(t, locale);
  const today = LocalDate.parse(await portfolioToday(ctx));
  const cleans = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).tasksBetween(
    today.plusDays(-DAYS_BACK).toString(),
    today.plusDays(CLEANS_AHEAD_DAYS).toString(),
    { assigneeId: ctx.userId },
  );
  return cleansCalendar({
    name: t("calendar.name", { org: link.orgName }),
    nowMs: (await container()).clock.now().epochMilliseconds,
    cleans: cleans.map((c) => {
      const place = placeName(c.propertyTitle, c.unitName);
      const open = c.state === "assigned";
      const url = `${page}?date=${c.date}`;
      return {
        ...{ ...cleaningJob(c), timezone: c.timezone, open, url },
        title: open ? `${place} · ${t("ahead.new")}` : place,
        address: addressLine(c.address, locale),
        about: `${kind(c)} · ${next(c)}\n${t(open ? "calendar.answer" : "calendar.more")}\n${url}`,
      };
    }),
  });
}
