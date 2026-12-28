import { cleanerLanguage, jobsCalendar } from "@pms/core";
import { container } from "@/server/container";
import { cleanPageAt } from "@/server/clean-link";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { cleanWords } from "@/components/clean-words";
import { arrivalText } from "../job-text";

/** CLN-6: a cleaner's jobs for the calendar of their phone, which reads them again by itself. */
export const GET = publicRoute("cleaner_link", async (_req, { token }) => {
  const [c, page] = await Promise.all([container(), cleanPageAt(String(token))]);
  if (!page) throw notFound();
  const locale = cleanerLanguage(page.cleaner.language);
  const t = cleanWords(locale);
  const ics = jobsCalendar({
    name: t("calendar.name", { host: page.host }),
    url: `${c.config.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/clean/${String(token)}`,
    nowMs: c.clock.now().epochMilliseconds,
    jobs: page.jobs.map((j) => ({
      ...j,
      windowTo: j.windowTo ?? "23:59",
      title: `${j.title}: ${t(`types.${j.type}`)}`,
      about: arrivalText(j, t, locale) ?? "",
    })),
  });
  return new Response(ics, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": 'inline; filename="cleans.ics"',
      "cache-control": "private, no-cache",
    },
  });
});
