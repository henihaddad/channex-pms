import { headers } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { rawRows, sql } from "@pms/db";
import { dayIn } from "@pms/core";
import { dayHere } from "@/server/today";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { listGroups } from "../properties/properties.actions";
import { CalendarView, type CalendarMode } from "@/components/calendar-view";
import { CALENDAR_LABEL_KEYS, type CalendarLabels } from "@/components/calendar-labels";
import { smartSuggestions, type SmartSuggestion } from "@/server/smart-pricing";
import { YearView } from "./year-view";

/**
 * The listings the switchers offer, and the price tips: what a pricing engine proposes through
 * the rate import, and what smart pricing suggests.
 */
const loadCalendarContext = withPermission<
  [],
  {
    properties: Array<{ id: string; title: string; timezone: string }>;
    tips: Array<{ propertyId: string | null; title: string; link: string }>;
    smart: SmartSuggestion[];
    smartPlanIds: string[];
  }
>("ari:read", { scope: "organization", audit: false }, async (ctx) => ({
  properties: await rawRows<{ id: string; title: string; timezone: string }>(
    ctx.tx,
    sql`select id, title, timezone from property where archived_at is null and state <> 'archived' order by title, id`,
  ),
  ...(await smartSuggestions(ctx)),
  tips: await rawRows<{ propertyId: string | null; title: string; link: string }>(
    ctx.tx,
    sql`select property_id as "propertyId", title, link from alert where type = 'rate_import_pending' and state = 'open' order by created_at desc limit 20`,
  ),
}));

export async function generateMetadata() {
  const t = await getTranslations("calendar");
  return { title: t("title") };
}

/** A phone, as the browser says before any script runs: Client Hints, else the user agent. */
async function looksLikePhone(): Promise<boolean> {
  const h = await headers();
  const hint = h.get("sec-ch-ua-mobile");
  if (hint) return hint.includes("1");
  return /Mobi|iPhone|Android.+Mobile/i.test(h.get("user-agent") ?? "");
}

const VIEWS: readonly CalendarMode[] = ["strip", "month", "year", "day"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The calendar (spec 06 §6.2): strip, month and year views of the same nights. Older links
 * say `property` and `date` (low-occupancy alerts); they open the same nights as
 * `propertyId` and `from`.
 */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [t, tsp, locale, messages] = await Promise.all([
    getTranslations("calendar"),
    getTranslations("smartPricing"),
    getLocale(),
    getMessages(),
  ]);
  const [groups, ctx, phone, most] = await Promise.all([
    guard(() => listGroups()),
    guard(() => loadCalendarContext()),
    looksLikePhone(),
    dayHere(),
  ]);
  // raw: the views format placeholders and ICU plurals themselves, with the count they know
  const labels = Object.fromEntries(
    CALENDAR_LABEL_KEYS.map((k) => [k, t.raw(k) as string]),
  ) as CalendarLabels;
  const tips = [
    ...ctx.tips,
    ...[...ctx.smart]
      .sort((a, b) => b.nights - a.nights)
      .map((s) => ({
        propertyId: s.propertyId,
        title: tsp("tip", { listing: s.name, n: s.nights }),
        link: `/calendar/smart-pricing/${s.ratePlanId}#changes`,
      })),
  ];
  const propertyId = sp.propertyId ?? sp.property;
  // one listing goes by its own clock, all of them by the one most of them live by
  const own = ctx.properties.find((p) => p.id === propertyId)?.timezone;
  const here = own ? { today: dayIn(new Date().toISOString(), own), zone: own } : most;
  const { today } = here;
  const fromParam = sp.from ?? sp.date;
  const from = fromParam && ISO.test(fromParam) ? fromParam : today;
  const view = VIEWS.includes(sp.view as CalendarMode) ? (sp.view as CalendarMode) : undefined;
  const days = [14, 30, 60, 90].includes(Number(sp.days)) ? Number(sp.days) : 14;

  if (ctx.properties.length === 0)
    return (
      <div className="space-y-5">
        <PageHeader title={t("title")} titleOnPhone={false} />
        <Card>
          <EmptyState
            data-testid="calendar-empty"
            title={t("emptyTitle")}
            description={t("emptyBody")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("addProperty")}
              </LinkButton>
            }
            preview={<EmptyGridPreview />}
          />
        </Card>
      </div>
    );

  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} titleOnPhone={false} />
      {view === "year" ? (
        <YearView
          propertyId={
            ctx.properties.some((p) => p.id === propertyId) ? propertyId! : ctx.properties[0]!.id
          }
          properties={ctx.properties}
          from={sp.from && ISO.test(sp.from) ? sp.from : today}
          today={today}
          tipsCount={tips.length}
          labels={labels}
        />
      ) : (
        <NextIntlClientProvider locale={locale} messages={{ priceHistory: messages.priceHistory }}>
          <CalendarView
            view={view}
            start={from}
            days={days}
            propertyId={propertyId}
            groups={groups}
            properties={ctx.properties}
            tips={tips}
            smartPlanIds={ctx.smartPlanIds}
            dayHere={here}
            phone={phone}
            labels={labels}
          />
        </NextIntlClientProvider>
      )}
    </div>
  );
}

/** The empty state's picture: a few rows of nights, some booked, some selected. */
function EmptyGridPreview() {
  const rows = ["........", "....sss.", "..bb..sss"];
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[2fr_repeat(7,1fr)] gap-1.5">
          <span className="h-6 rounded-md bg-default" />
          {Array.from({ length: 7 }, (_, j) => {
            const c = r[j + 1];
            return (
              <span
                key={j}
                className={`h-6 rounded-md ${c === "b" ? "bg-accent" : c === "s" ? "bg-teal-200" : "bg-surface"}`}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}
