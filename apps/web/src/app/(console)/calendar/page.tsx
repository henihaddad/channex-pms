import { headers } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import { rawRows, sql, type AlertRow } from "@pms/db";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { currentAccess } from "@/server/access";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { alertWords } from "../alerts/words";
import { listGroups } from "../properties/properties.actions";
import { CalendarView, type CalendarMode } from "@/components/calendar-view";
import { CALENDAR_LABEL_KEYS, type CalendarLabels } from "@/components/calendar-labels";
import { YearView } from "./year-view";

type Tip = { propertyId: string | null; title: string; link: string };

/**
 * The listings the switchers offer, and what waits for a yes: the pricing engine's proposals and
 * the price rules' suggestions (the price tips).
 */
const loadCalendarContext = withPermission<
  [],
  {
    properties: Array<{ id: string; title: string }>;
    imports: Array<
      Pick<AlertRow, "type" | "facts" | "title" | "detail" | "link"> & { propertyId: string }
    >;
    suggested: Array<{ propertyId: string; title: string; nights: number }>;
    canMove: boolean;
  }
>("ari:read", { scope: "organization", audit: false }, async (ctx) => ({
  properties: await rawRows<{ id: string; title: string }>(
    ctx.tx,
    sql`select id, title from property where archived_at is null and state <> 'archived' order by title, id`,
  ),
  imports: await rawRows(
    ctx.tx,
    sql`select property_id as "propertyId", type, facts, title, detail, link from alert where type = 'rate_import_pending' and state = 'open' order by created_at desc limit 20`,
  ),
  suggested: await rawRows<{ propertyId: string; title: string; nights: number }>(
    ctx.tx,
    sql`select p.id as "propertyId", p.title, (y.summary->>'nights')::int as nights
      from yield_settings y join property p on p.id = y.property_id
      where y.mode = 'suggest' and (y.summary->>'nights')::int > 0
        and p.archived_at is null and p.state <> 'archived' order by nights desc, p.title`,
  ),
  canMove: ctx.can("booking:modify"),
}));

/** One line for the price rules however many listings they have something to say about. */
function ruleTips(
  suggested: ReadonlyArray<{ propertyId: string; title: string; nights: number }>,
  t: Awaited<ReturnType<typeof getTranslations<"calendar">>>,
): Tip[] {
  const [only, ...others] = suggested;
  if (!only) return [];
  if (others.length === 0)
    return [
      {
        propertyId: only.propertyId,
        title: t("tipRules", { name: only.title, n: only.nights }),
        link: `/calendar/rules/listing/${only.propertyId}`,
      },
    ];
  const nights = suggested.reduce((n, s) => n + s.nights, 0);
  return [
    {
      propertyId: null,
      title: t("tipRulesMany", { n: nights, listings: suggested.length }),
      link: "/calendar/rules",
    },
  ];
}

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
  const t = await getTranslations("calendar");
  // the calendar is open to people who have no business with groups: they get no choice of one
  const access = await currentAccess();
  const [groups, ctx, phone] = await Promise.all([
    !access || access.can("group:read") ? guard(() => listGroups()) : [],
    guard(() => loadCalendarContext()),
    looksLikePhone(),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  // raw: the views format placeholders and ICU plurals themselves, with the count they know
  const labels = Object.fromEntries(
    CALENDAR_LABEL_KEYS.map((k) => [k, t.raw(k) as string]),
  ) as CalendarLabels;
  const ta = (await getTranslations("alertsPage")) as unknown as Parameters<typeof alertWords>[1];
  const locale = await getLocale();
  const tips: Tip[] = [
    ...ruleTips(ctx.suggested, t),
    ...ctx.imports.map((a) => ({
      propertyId: a.propertyId,
      title: alertWords(a, ta, locale).title,
      link: a.link,
    })),
  ];
  const propertyId = sp.propertyId ?? sp.property;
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
          tipsCount={tips.length}
          labels={labels}
        />
      ) : (
        <CalendarView
          view={view}
          start={from}
          days={days}
          propertyId={propertyId}
          groups={groups}
          properties={ctx.properties}
          tips={tips}
          canMove={ctx.canMove}
          phone={phone}
          labels={labels}
        />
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
