import { Suspense } from "react";
import { forbidden, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import {
  Card,
  Chip,
  EmptyState,
  LinkButton,
  PageHeader,
  Stat,
  SubmitButton,
} from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { elapsed, longDay, percent, roughMoney } from "@/lib/format";
import { currentAccess } from "@/server/access";
import { currentUserProfile, memberships } from "@/server/auth-flows";
import { consoleContext, type OnboardingTrack } from "@/server/console-context";
import { guard } from "@/server/guard";
import { currentOrgId, currentSession } from "@/server/session";
import { todayView, type TodayView } from "@/server/today";
import { withPermission } from "@/server/with-permission";
import { alertWords } from "./alerts/words";
import { FirstRun } from "./first-run";
import { homeOf } from "./places";
import { startLabels } from "./start-labels";
import { Activity } from "./today/activity";
import { needsOf, type Need, type Say } from "./today/needs";
import { Arriving, Leaving } from "./today/stays";
import { Week } from "./today/week";
import { WorthDoing, WorthDoingLoading } from "./today/worth-doing";
import { openSampleAction } from "./workspace.actions";

const load = withPermission<[string | null], TodayView>(
  "report:read",
  { scope: "organization", audit: false },
  (ctx, propertyId) => todayView(ctx, propertyId),
);

export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("dashboard") };
}

/**
 * Today (spec 11 §11.2): the day's four numbers, then what needs a person, who comes and goes and
 * what is still open for them; beside it what is worth doing, the week ahead and what happened.
 * Before the first property is live the page is the first-run checklist instead. The month's
 * KPIs live on Reports.
 */
export default async function TodayPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  // everybody signs in to this address; whose work is on another page goes there (RBAC-11)
  const access = await currentAccess();
  const home = access ? homeOf(access) : "/";
  if (home === null) forbidden();
  if (home !== "/") redirect(home);
  // independent reads in one round; the session, org and context are cached from the layout
  const [t, d, session, orgId] = await Promise.all([
    getTranslations("dashboard"),
    guard(() => load(sp.property ?? null)),
    currentSession(),
    currentOrgId(),
  ]);
  if (!session) throw new Error("no session");
  const [orgs, me, cx] = await Promise.all([
    memberships(session.userId),
    currentUserProfile(session.userId),
    orgId ? consoleContext(orgId) : Promise.resolve(null),
  ]);
  const org = orgs.find((o) => o.orgId === orgId) ?? orgs[0];
  const setup = cx?.onboarding ?? null;
  const connect = setup?.find((tr) => tr.key === "connect");
  const firstRun = connect && !connect.done && !d.details.anyBooking ? setup : null;
  return (
    <div className="flex flex-col gap-5" data-testid="dashboard" data-role={d.role}>
      <Header d={d} place={d.details.city ?? org?.name ?? ""} />
      <span className="sr-only">{t("welcome", { name: org?.name ?? "" })}</span>
      {firstRun ? (
        <Start tracks={firstRun} firstName={(me?.name ?? "").trim().split(/\s+/)[0] ?? ""} />
      ) : d.role === "viewer" ? (
        <Suspense fallback={<WorthDoingLoading />}>
          <WorthDoing />
        </Suspense>
      ) : (
        <Day d={d} />
      )}
    </div>
  );
}

async function Header({ d, place }: { d: TodayView; place: string }) {
  const [tt, tn, locale] = await Promise.all([
    getTranslations("dashboard.t"),
    getTranslations("nav"),
    getLocale(),
  ]);
  const refused = d.queue.failedCells + d.queue.conflictedCells;
  const { anyChannel, lastSyncAt } = d.details;
  return (
    <PageHeader
      title={tn("dashboard")}
      titleOnPhone={false}
      description={tt("dateLine", { date: longDay(d.today, locale), place })}
      actions={
        <Link href={anyChannel ? "/sync-health" : "/channels/connect"} className="max-lg:hidden">
          <Chip color={refused > 0 ? "warning" : anyChannel ? "success" : "default"}>
            {refused > 0
              ? tt("need.failedSync", { n: refused })
              : !anyChannel
                ? tt("noChannel")
                : lastSyncAt
                  ? tt("syncedAgo", { ago: elapsed(lastSyncAt, new Date(), locale) })
                  : tt("synced")}
          </Chip>
        </Link>
      }
    />
  );
}

/** The working day, for everybody who runs it. */
async function Day({ d }: { d: TodayView }) {
  const [tt, ta, locale] = await Promise.all([
    getTranslations("dashboard.t"),
    getTranslations("alertsPage"),
    getLocale(),
  ]);
  const needs = needsOf(
    d,
    tt as unknown as Say,
    (a) => alertWords(a, ta as unknown as Parameters<typeof alertWords>[1], locale),
    locale,
  );
  const { stays } = d;
  return (
    <>
      <Numbers d={d} />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-5">
          <NeedsYou needs={needs} />
          {stays ? (
            <>
              <Arriving
                rows={stays.arriving}
                stays={d.details.stays}
                wishes={stays.wishes}
                total={d.board.arrivals}
              />
              <Leaving rows={stays.leaving} stays={d.details.stays} total={d.board.departures} />
            </>
          ) : null}
        </div>
        <div className="flex flex-col gap-5">
          <Suspense fallback={<WorthDoingLoading />}>
            <WorthDoing />
          </Suspense>
          <Week nights={d.next7} />
          {stays ? <Activity rows={stays.changed} today={d.today} timezone={d.timezone} /> : null}
        </div>
      </div>
    </>
  );
}

/** The four numbers, each with the line that says what is behind it. */
async function Numbers({ d }: { d: TodayView }) {
  const [t, tt, locale] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    getLocale(),
  ]);
  const { board, details: det } = d;
  const [only, ...others] = board.revenue;
  const before = only?.lastWeekMinor ?? 0;
  const change =
    only && others.length === 0 && before > 0
      ? Math.round(((only.todayMinor - before) / before) * 100)
      : null;
  const weekday = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${d.today}T12:00:00Z`));
  return (
    <section
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      data-testid="today-board"
      aria-label={t("today")}
    >
      <Stat
        href="/reservations?view=arrivals_today"
        label={t("arrivals")}
        value={String(board.arrivals)}
        hint={board.arrivals > 0 ? tt("formsDone", { n: det.arrivalsFormsDone }) : undefined}
      />
      <Stat
        href="/reservations?view=departures_today"
        label={t("departures")}
        value={String(board.departures)}
        hint={
          det.sameDayChangeovers > 0 ? tt("changeovers", { n: det.sameDayChangeovers }) : undefined
        }
      />
      <Stat
        className="hidden lg:flex"
        label={t("occupancyTonight")}
        value={percent(
          board.occupancyTonightBps === null ? null : board.occupancyTonightBps / 10_000,
          { locale },
        )}
        hint={t("unitsTonight", { sold: board.roomsSoldTonight, total: board.roomsAvailable })}
        testId="occupancy-tonight"
      />
      <Stat
        className="hidden lg:flex"
        label={t("revenueToday")}
        value={
          board.revenue
            .filter((x) => x.todayMinor > 0)
            .map((x) => roughMoney(x.todayMinor, x.currency, locale))
            .join(" · ") || "—"
        }
        hint={
          change === null
            ? undefined
            : change === 0
              ? tt("sameAsLastWeek", { weekday })
              : tt("vsLastWeek", {
                  delta: `${change > 0 ? "+" : "−"}${String(Math.abs(change))}%`,
                  weekday,
                })
        }
      />
    </section>
  );
}

async function NeedsYou({ needs }: { needs: readonly Need[] }) {
  const t = await getTranslations("dashboard");
  return (
    <Card
      title={t("needsYou")}
      data-testid="action-queue"
      actions={
        needs.length > 0 ? (
          <span className="text-xs text-muted">{t("things", { n: needs.length })}</span>
        ) : undefined
      }
    >
      {needs.length === 0 ? <EmptyState title={t("queueEmpty")} className="py-1" /> : null}
      <ul className="-my-1 flex flex-col" data-testid="alerts-widget">
        {needs.map((n) => (
          <li
            key={n.key}
            className="relative flex items-center gap-3 border-b border-border/70 py-3 text-sm last:border-b-0"
            data-testid={n.alert ? "alert-row" : "need-row"}
          >
            <span
              aria-hidden="true"
              className={cn("h-2 w-2 shrink-0 rounded-full", n.urgent ? "bg-danger" : "bg-badge")}
            />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {n.urgent ? <span className="sr-only">{t("urgent")} </span> : null}
                {n.title}
              </p>
              {n.sub ? <p className="truncate text-xs text-muted">{n.sub}</p> : null}
            </div>
            {/* one link per row; on a phone the whole row is its target */}
            <LinkButton
              href={n.href}
              size="sm"
              className="shrink-0 max-lg:h-auto max-lg:min-h-0 max-lg:border-0 max-lg:bg-transparent max-lg:p-0 max-lg:text-lg max-lg:text-muted max-lg:after:absolute max-lg:after:inset-0"
              aria-label={`${n.cta}: ${n.title}`}
            >
              <span className="hidden lg:inline">{n.cta}</span>
              <span className="rtl:-scale-x-100 lg:hidden" aria-hidden="true">
                ›
              </span>
            </LinkButton>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Before the first listing is live: the checklist, a sample to look at, and a person to ask. */
async function Start({ tracks, firstName }: { tracks: OnboardingTrack[]; firstName: string }) {
  const [t, tt, tob] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    getTranslations("onboarding"),
  ]);
  const L = startLabels(tob);
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <FirstRun
        tracks={tracks}
        labels={{
          title: tt("first.title", { name: firstName }),
          lead: tt("first.lead"),
          of: (done, total) => tt("first.of", { done, total }),
          orgCreated: tt("first.orgCreated"),
          minutes: (n) => tt("first.minutes", { n }),
          start: tt("first.start"),
          done: tt("first.done"),
          locked: tt("first.locked"),
          tracks: L.tracks,
          steps: L.steps,
          waiting: L.waiting,
          call: tt("first.call"),
          guide: tt("first.guide"),
          help: tt("first.help"),
          previewTitle: tt("first.previewTitle"),
          previewBody: tt("first.previewBody"),
          addProperty: tt("first.addProperty"),
        }}
      />
      <div className="flex flex-col gap-5">
        <Card title={tt("first.sampleTitle")} data-testid="sample-card">
          <p className="text-sm leading-relaxed text-muted">{tt("first.sampleBody")}</p>
          <form action={openSampleAction} className="mt-3">
            <SubmitButton fullWidth pendingLabel={tt("first.samplePending")} testId="sample-open">
              {tt("first.sampleCta")}
            </SubmitButton>
          </form>
        </Card>
        <Card title={tt("first.getTitle")}>
          <ul className="flex flex-col gap-2 text-sm">
            {(["get1", "get2", "get3", "get4"] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <span className="text-success" aria-hidden="true">
                  ✓
                </span>
                {tt(`first.${k}`)}
              </li>
            ))}
          </ul>
        </Card>
        <PersonCard
          L={{
            title: t("person.title"),
            byline: tt("first.byline"),
            body: t("person.body"),
            email: t("person.email"),
            whatsapp: tt("first.whatsapp"),
            call: t("person.call"),
          }}
        />
        <Card title={t("importCard.title")}>
          <p className="text-sm leading-relaxed text-muted">{t("importCard.body")}</p>
          <LinkButton href="/properties/import" variant="primary" className="mt-3 w-full">
            {t("importCard.cta")}
          </LinkButton>
        </Card>
      </div>
    </div>
  );
}

function PersonCard({
  L,
}: {
  L: { title: string; byline: string; body: string; email: string; whatsapp: string; call: string };
}) {
  const whatsapp = process.env.SUPPORT_WHATSAPP;
  return (
    <Card>
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-linear-to-br from-[#34d399] to-[#22d3ee] text-sm font-bold text-[#0b1020]">
          HH
        </span>
        <div>
          <h2 className="text-base font-bold">{L.title}</h2>
          <p className="text-xs text-muted">{L.byline}</p>
        </div>
      </div>
      <p className="mt-3 text-sm leading-relaxed">{L.body}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <LinkButton href="/settings/support" size="sm">
          {L.email}
        </LinkButton>
        {whatsapp ? (
          <LinkButton href={`https://wa.me/${whatsapp.replace(/[^0-9]/g, "")}`} size="sm">
            {L.whatsapp}
          </LinkButton>
        ) : null}
        <LinkButton href="/settings/support#call" size="sm">
          {L.call}
        </LinkButton>
      </div>
    </Card>
  );
}
