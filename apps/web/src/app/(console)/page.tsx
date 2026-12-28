import Link from "@/components/link";
import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import type { Permission } from "@pms/authz";
import { PUT_RIGHT_BY } from "@pms/core";
import { alertText } from "@/components/alert-text";
import { Dots } from "@/components/dots";
import { PhoneInvite } from "@/components/phone-invite";
import { Card, Chip, EmptyState, LinkButton, PageHeader, Stat } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { opens, startPage } from "@/lib/console-map";
import { guard, partOf } from "@/server/guard";
import { myRights } from "@/server/my-rights";
import { topOpportunities } from "@/server/opportunities";
import { whoIs } from "@/server/phone";
import { withPermission } from "@/server/with-permission";
import { currentOrgId, currentSession } from "@/server/session";
import { consoleContext } from "@/server/console-context";
import { currentRoleKey, currentUserProfile, memberships } from "@/server/auth-flows";
import {
  capital,
  channelLabel,
  clock,
  dateThere,
  day as dayLabel,
  dayClock,
  dayInWords,
  dayMonth,
  duration,
  elapsed,
  instant,
  money,
  percent,
  signed,
  stay,
  written,
} from "@/lib/format";
import { loadCleansForNobody } from "./brief/brief.actions";
import { FirstRun } from "./first-run";
import { startLabels } from "./start-labels";
import { OpportunityCards } from "./opportunities/opportunity-cards";
import { loadDashboard } from "./reports/reports.actions";
import { loadNightsAtRisk } from "./reservations/double-bookings/double-bookings.actions";
import { loadQuotesEndingToday } from "./reservations/quotes/quotes.actions";
import { loadRequestsWaiting } from "./reservations/requests/requests.actions";
import { listReservations } from "./reservations/reservations.actions";

const channelName = (c: string | null | undefined): string => channelLabel(c);
const nowMs = () => Date.now();
/** A name or an hour keeps its own direction, whatever the line it stands in. */
const apart = (text: string): string => `\u2068${text}\u2069`;

const loadWorthDoing = withPermission(
  "report:read",
  { scope: "organization", audit: false },
  (ctx) => topOpportunities(ctx, 3),
);

/**
 * Today (spec 11 §11.2, design canvas November 2026): the day's four numbers, then what needs a
 * person (each row says which booking or owner and has the button that clears it), who arrives
 * and what is still open for them, what happened, and the week ahead. Before the first property
 * is live the page is the first-run checklist instead. The month's KPIs live on Reports.
 * It shows each role its own part (spec 02 §2.4a), and whoever's day is another page starts there.
 */
export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("dashboard") };
}

export default async function TodayPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [rights, session, orgId] = await Promise.all([
    myRights(),
    currentSession(),
    currentOrgId(),
  ]);
  if (!session) throw new Error("no session");
  const start = startPage(rights);
  if (start !== "/") redirect(start);
  if (!opens(rights, "/") && orgId && (await currentRoleKey(session.userId, orgId)) === "owner")
    redirect("/owner");
  // independent reads in one round; the org and context are cached from the layout
  const [t, tt, tn, tp, locale, d] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    getTranslations("nav"),
    getTranslations("phone.invite"),
    getLocale(),
    guard(() => loadDashboard({ propertyId: sp.property ?? null })),
  ]);
  const [orgs, me, cx] = await Promise.all([
    memberships(session.userId),
    currentUserProfile(session.userId),
    orgId ? consoleContext(orgId) : Promise.resolve(null),
  ]);
  const org = orgs.find((o) => o.orgId === orgId) ?? orgs[0];
  const { today, zone, elsewhere } = d.day;
  const setup = cx?.onboarding ?? null;
  const connect = setup?.find((tr) => tr.key === "connect");
  const firstRun =
    Boolean(connect && !connect.done) && !d.details.anyBooking && rights.may("property:create");
  const firstName = (me?.name ?? "").trim().split(/\s+/)[0] ?? "";

  const dateLine = written(
    new Date(`${today}T12:00:00Z`),
    { weekday: "long", day: "numeric", month: "long" },
    locale,
  );
  const place = d.details.city ?? org?.name ?? "";

  const header = (
    <PageHeader title={tn("dashboard")} titleOnPhone={false}>
      <div className="-mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {tt("dateLine", { date: dateLine, place })}
          <span className="sr-only">{t("welcome", { name: org?.name ?? "" })}</span>
          {elsewhere.length > 0 ? (
            <span className="mt-0.5 block" data-testid="other-day">
              {elsewhere
                .map((o) =>
                  tt("otherDay", {
                    n: o.listings,
                    when: o.today > today ? "later" : "earlier",
                    day: dayInWords(o.today, locale, true),
                  }),
                )
                .join(" ")}{" "}
              {tt("dayOfMost")}
            </span>
          ) : null}
        </p>
        <SyncPill
          issues={d.queue.failedCells + d.queue.conflictedCells}
          issuesText={tt("need.failedSync", { n: d.queue.failedCells + d.queue.conflictedCells })}
          okText={
            d.details.lastSyncAt
              ? tt("syncedAgo", { ago: elapsed(d.details.lastSyncAt, new Date(), locale) })
              : tt("noChannel")
          }
          href={opens(rights, "/sync-health") ? "/sync-health" : null}
        />
      </div>
    </PageHeader>
  );

  if (firstRun && setup) {
    const tob = await getTranslations("onboarding");
    const L = startLabels(tob);
    return (
      <div className="flex flex-col gap-5" data-testid="dashboard" data-role={d.role}>
        {header}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <FirstRun
            tracks={setup}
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
      </div>
    );
  }

  const arrivals = await partOf(() => listReservations({ view: "arrivals_today", limit: 8 }));
  const since = shiftDays(today, -1);
  const [atRisk, asked, quotes, homeless, booked, modified, worth, messages, topp, ta] =
    await Promise.all([
      guard(() => loadNightsAtRisk()),
      partOf(() => loadRequestsWaiting()),
      partOf(() => loadQuotesEndingToday()),
      partOf(() => loadCleansForNobody(today)),
      partOf(() => listReservations({ dateType: "booked", from: since, limit: 12 })),
      partOf(() => listReservations({ view: "modified_since_yesterday", limit: 12 })),
      rights.may("ari:bulk_execute") ? guard(() => loadWorthDoing()) : null,
      getMessages(),
      getTranslations("opportunities"),
      getTranslations("alertWords"),
    ]);
  const recent =
    booked && modified
      ? [...new Map([...booked.rows, ...modified.rows].map((r) => [r.id, r])).values()]
      : null;
  const cur = d.month.currency;
  const det = d.details;
  const syncIssues = d.queue.failedCells + d.queue.conflictedCells;
  const showOps = d.role !== "viewer";
  const bookings = rights.may("booking:read");

  // the four numbers, each with the line that says what is behind it
  const weekdayLastWeek = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${today}T12:00:00Z`));
  const revDelta =
    det.revenueSameDayLastWeekMinor > 0
      ? Math.round(
          ((d.board.revenueTodayMinor - det.revenueSameDayLastWeekMinor) /
            det.revenueSameDayLastWeekMinor) *
            100,
        )
      : null;

  // Needs you: one row per thing, saying which booking, owner or property it means
  type Need = {
    key: string;
    title: string;
    sub: string;
    href: string;
    cta: string;
    /** Who can put it right: one of these is enough. An alert is for whoever reads its page. */
    by?: readonly Permission[];
    alert?: boolean;
  };
  const needs: Need[] = [];
  const q = d.queue;
  // before anything else: two guests, one bed (spec 08 §8.11a)
  const [double] = atRisk.doubles;
  if (double)
    needs.push({
      key: "doubleBooking",
      by: PUT_RIGHT_BY.double_booking,
      title:
        atRisk.doubles.length === 1
          ? tt("need.doubleBooking", { property: double.property })
          : tt("need.doubleBookingMore", { n: atRisk.doubles.length }),
      sub: tt(atRisk.doubles.length === 1 ? "need.doubleBookingSub" : "need.doubleBookingMoreSub", {
        property: double.property,
        day: dayMonth(double.from, locale),
      }),
      href: "/reservations/double-bookings",
      cta: tt("need.cta.doubleBooking"),
    });
  // Airbnb drops a request after a day, whatever else waits (spec 09 §9.2)
  const [request] = asked ?? [];
  if (request) {
    const one = asked?.length === 1;
    const by = request.respondBy ? instant(request.respondBy) : null;
    const minutes = by ? Math.floor((Date.parse(by) - nowMs()) / 60_000) : null;
    needs.push({
      key: "request",
      by: PUT_RIGHT_BY.request,
      title: one
        ? tt("need.request", {
            kind: request.kind,
            guest: apart(request.guestName ?? tt("need.someGuest")),
            property: apart(request.propertyTitle),
          })
        : tt("need.requestMore", { n: asked?.length ?? 0 }),
      sub: [
        one ? null : tt("need.requestFirst", { property: request.propertyTitle }),
        by ? tt("need.requestBy", { when: dayClock(by, request.timezone, locale) }) : null,
        // a change to a stay in March has no hurry worth a countdown
        minutes !== null && minutes < 24 * 60
          ? tt("need.requestLeft", { time: duration(Math.max(1, minutes), locale) })
          : null,
      ]
        .filter((x): x is string => x !== null)
        .map(apart)
        .join(" · "),
      href: "/reservations/requests",
      cta: tt("need.cta.request"),
    });
  }
  if (q.unmapped > 0 && det.unmapped)
    needs.push({
      key: "unmapped",
      by: PUT_RIGHT_BY.unmapped,
      title: tt("need.unmapped", { channel: channelName(det.unmapped.channel) }),
      sub: tt("need.unmappedSub", {
        property: det.unmapped.propertyTitle,
        day: dayLabel(det.unmapped.arrivalDate, locale),
        nights: det.unmapped.nights,
      }),
      href: "/reservations/unmapped",
      cta: tt("need.cta.unmapped"),
    });
  if (d.inbox.breaching > 0)
    needs.push({
      key: "breaching",
      by: PUT_RIGHT_BY.waiting,
      title: tt("need.breaching", { n: d.inbox.breaching }),
      sub: det.oldestBreachingSince
        ? tt("need.breachingSub", { ago: elapsed(det.oldestBreachingSince, new Date(), locale) })
        : "",
      href: "/inbox?view=breaching_sla",
      cta: tt("need.cta.breaching"),
    });
  else if (d.inbox.needsReply > 0)
    needs.push({
      key: "needsReply",
      by: PUT_RIGHT_BY.waiting,
      title: tt("need.needsReply", { n: d.inbox.needsReply }),
      sub: tt("need.needsReplySub"),
      href: "/inbox",
      cta: tt("need.cta.needsReply"),
    });
  // an offer that runs out tonight: whoever wrote it can still ask, or give them another day
  const [quote] = quotes ?? [];
  if (quote) {
    const about = {
      home: quote.home,
      dates: stay(quote.arrival, quote.departure, locale),
    };
    const one = quotes?.length === 1;
    needs.push({
      key: "quote",
      by: PUT_RIGHT_BY.quote,
      title: one
        ? tt("need.quote", { guest: quote.guest })
        : tt("need.quoteMore", { n: quotes?.length ?? 0 }),
      sub: tt(
        one ? (quote.seenAt ? "need.quoteOpened" : "need.quoteNotOpened") : "need.quoteMoreSub",
        about,
      ),
      href: one ? `/reservations/quotes/${quote.id}` : "/reservations/quotes",
      cta: tt("need.cta.quote"),
    });
  }
  if (det.changeoverNoCleaner.count > 0)
    needs.push({
      key: "changeover",
      by: PUT_RIGHT_BY.clean,
      title:
        det.changeoverNoCleaner.count === 1
          ? tt("need.changeover")
          : tt("need.changeoverMore", { n: det.changeoverNoCleaner.count }),
      sub: det.changeoverNoCleaner.first
        ? tt("need.changeoverSub", {
            property: det.changeoverNoCleaner.first.propertyTitle,
            from: det.changeoverNoCleaner.first.from,
            to: det.changeoverNoCleaner.first.to,
          })
        : "",
      href: "/operations",
      cta: tt("need.cta.changeover"),
    });
  if (homeless)
    needs.push({
      key: "clean",
      by: PUT_RIGHT_BY.clean,
      title: tt("need.clean", { n: homeless.n }),
      sub: tt(homeless.date === today ? "need.cleanToday" : "need.cleanTomorrow", {
        property: homeless.home,
      }),
      href: homeless.n === 1 ? `/operations/cleans/${homeless.taskId}` : "/operations",
      cta: tt("need.cta.changeover"),
    });
  if (q.unassignedArrivals > 0 && det.unassigned)
    needs.push({
      key: "unassigned",
      by: PUT_RIGHT_BY.room,
      title: tt("need.unassigned", { n: q.unassignedArrivals }),
      sub: tt("need.unmappedSub", {
        property: det.unassigned.propertyTitle,
        day: dayLabel(det.unassigned.arrivalDate, locale),
        nights: det.unassigned.nights,
      }),
      href: "/reservations?view=unassigned",
      cta: tt("need.cta.unassigned"),
    });
  if (det.failedPayouts.count > 0 && det.failedPayouts.first)
    needs.push({
      key: "payout",
      by: PUT_RIGHT_BY.payout,
      title:
        det.failedPayouts.count === 1
          ? tt("need.payout", { owner: det.failedPayouts.first.ownerName })
          : tt("need.payoutMore", { n: det.failedPayouts.count }),
      sub: tt("need.payoutSub", {
        amount: money(
          det.failedPayouts.first.amountMinor,
          det.failedPayouts.first.currency,
          locale,
        ),
        reason: det.failedPayouts.first.reason ?? tt("need.payoutNoReason"),
      }),
      href: "/owners/payouts",
      cta: tt("need.cta.payout"),
    });
  if (det.statementsToReview.count > 0 && det.statementsToReview.first) {
    const st = det.statementsToReview.first;
    const period = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      month: "long",
      timeZone: "UTC",
    }).format(new Date(`${st.periodFrom}T12:00:00Z`));
    needs.push({
      key: "statement",
      by: PUT_RIGHT_BY.statement,
      title:
        det.statementsToReview.count === 1
          ? tt("need.statement", { period, owner: st.ownerName })
          : tt("need.statementMore", { n: det.statementsToReview.count }),
      sub:
        st.netDueMinor === null
          ? ""
          : tt("need.statementSub", { amount: money(st.netDueMinor, st.currency, locale) }),
      href:
        det.statementsToReview.count === 1
          ? `/owners/statements/${st.statementId}`
          : "/owners/statements",
      cta: tt("need.cta.statement"),
    });
  }
  if (syncIssues > 0)
    needs.push({
      key: "failedSync",
      by: PUT_RIGHT_BY.sync,
      title: tt("need.failedSync", { n: syncIssues }),
      sub: tt("need.failedSyncSub"),
      href: "/sync-health",
      cta: tt("need.cta.failedSync"),
    });
  const [unreadable] = atRisk.unreadable;
  if (unreadable)
    needs.push({
      key: "calendarUnreadable",
      by: PUT_RIGHT_BY.calendar,
      title:
        atRisk.unreadable.length === 1
          ? tt("need.calendarUnreadable", { site: unreadable.name })
          : tt("need.calendarUnreadableMore", { n: atRisk.unreadable.length }),
      sub: tt("need.calendarUnreadableSub", { property: unreadable.property }),
      href:
        atRisk.unreadable.length === 1
          ? `/channels/calendars/${unreadable.linkId}`
          : "/channels/calendars",
      cta: tt("need.cta.calendarUnreadable"),
    });
  if (q.unackedRevisions > 0)
    needs.push({
      key: "unacked",
      by: PUT_RIGHT_BY.sync,
      title: tt("need.unacked", { n: q.unackedRevisions }),
      sub: tt("need.unackedSub"),
      href: "/sync-health",
      cta: tt("need.cta.unacked"),
    });
  if (q.openDisputes > 0)
    needs.push({
      key: "disputes",
      by: PUT_RIGHT_BY.statement,
      title: tt("need.disputes", { n: q.openDisputes }),
      sub: "",
      href: "/owners/statements",
      cta: tt("need.cta.disputes"),
    });
  if (q.expiringCards > 0)
    needs.push({
      key: "expiringCards",
      by: ["payment:capture", "charge:create"],
      title: tt("need.expiringCards", { n: q.expiringCards }),
      sub: tt("need.expiringCardsSub"),
      href: "/reservations?view=payment_action_needed",
      cta: tt("need.cta.expiringCards"),
    });
  // what the reader cannot open or not put right is somebody else's to do
  const mine = needs.filter(
    (n) => opens(rights, n.href) && (n.by === undefined || n.by.some((right) => rights.may(right))),
  );
  // an alert that only repeats a row above is left to the bell; a slow week is an opportunity
  // with a button below, not a row that opens a list of alerts
  const said = new Set<string>([
    "low_occupancy",
    ...(d.inbox.breaching > 0 ? ["sla_breaches"] : []),
    ...(syncIssues > 0 ? ["sync_degraded"] : []),
    ...(q.unackedRevisions > 0 ? ["unacked_bookings"] : []),
    "double_booking",
    "calendar_unreadable",
  ]);
  const open = d.alerts.filter((a) => !said.has(a.type) && opens(rights, a.link));
  const alerts = open.slice(0, Math.max(0, 8 - mine.length));
  for (const a of alerts.map((row) => ({ ...row, ...alertText(row, ta, locale) })))
    mine.push({
      key: `alert-${a.id}`,
      title: a.title,
      sub: a.detail,
      href: a.link,
      cta: tt("need.cta.alert"),
      alert: true,
    });
  const moreAlerts = open.length - alerts.length;

  // Activity: what changed since yesterday, newest first
  const yesterday = shiftDays(today, -1);
  const when = (iso: string) => {
    const on = dateThere(iso, zone);
    if (on === today) return clock(instant(iso), zone, locale);
    return on === yesterday ? tt("act.yesterday") : dayMonth(on, locale);
  };
  const activity = recent
    ?.map((r) => {
      const isNew = dateThere(r.createdAt, zone) >= yesterday && r.status !== "cancelled";
      // each part keeps its own direction: a Latin name first would turn an Arabic line around
      const line = (...parts: string[]) =>
        parts.map((p) => `\u2068${p}\u2069`).join(locale === "ar" ? "، " : ", ");
      const range = `${dayMonth(r.arrivalDate, locale)}–${dayMonth(r.departureDate, locale)}`;
      const tags = [channelName(r.otaName), r.propertyTitle];
      if (r.status === "cancelled") tags.push(tt("act.reopened"));
      else if (r.mappingState !== "mapped" || r.unassignedRooms > 0) tags.push(tt("act.needsRoom"));
      return {
        at: r.updatedAt,
        tone: r.status === "cancelled" ? "danger" : isNew ? "warning" : "accent",
        lead:
          r.status === "cancelled"
            ? tt("act.cancelled")
            : isNew
              ? tt("act.newBooking")
              : r.guestName,
        text:
          r.status === "cancelled"
            ? line(r.guestName, range)
            : isNew
              ? line(r.guestName, range, money(r.totalAmountMinor, r.currency, locale))
              : tt("act.changed"),
        sub: tags,
        href: `/reservations/${r.id}`,
      };
    })
    .sort((x, y) => (y.at > x.at ? 1 : -1))
    .slice(0, 7);

  // Next 7 nights and the soft ones
  const weekday = (iso: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday: "short",
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));
  const weekdayLong = (iso: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday: "long",
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));
  const soft = d.next7.filter((n) => n.occupancyBps !== null && n.occupancyBps < 5000);
  const softNames = soft.map((n) => weekdayLong(n.date));
  const softText =
    softNames.length === 0
      ? tt("softNone")
      : // "Jeudi et vendredi sont calmes": day names are small in French, sentences begin large
        capital(
          tt("soft", {
            days:
              softNames.length === 1
                ? softNames[0]!
                : `${softNames.slice(0, -1).join(", ")} ${tt("and")} ${softNames.at(-1)!}`,
            n: softNames.length,
          }),
          locale,
        );

  const detailsFor = new Map(det.arrivals.map((a) => [a.bookingId, a]));

  return (
    <div className="flex flex-col gap-5" data-testid="dashboard" data-role={d.role}>
      {header}
      {orgId ? (
        <PhoneInvite
          who={whoIs(orgId, session.userId)}
          words={{ title: tp("title"), line: tp("line"), go: tp("go"), later: tp("later") }}
        />
      ) : null}

      <section
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        data-testid="today-board"
        aria-label={t("today")}
      >
        <Stat
          href={bookings ? "/reservations?view=arrivals_today" : undefined}
          label={t("arrivals")}
          value={String(d.board.arrivals)}
          hint={d.board.arrivals > 0 ? tt("formsDone", { n: det.arrivalsFormsDone }) : undefined}
        />
        <Stat
          href={bookings ? "/reservations?view=departures_today" : undefined}
          label={t("departures")}
          value={String(d.board.departures)}
          hint={
            det.sameDayChangeovers > 0
              ? tt("changeovers", { n: det.sameDayChangeovers })
              : undefined
          }
        />
        <Stat
          className="hidden lg:flex"
          label={t("occupancyTonight")}
          value={percent(
            d.board.occupancyTonightBps === null ? null : d.board.occupancyTonightBps / 10_000,
          )}
          hint={t("unitsTonight", {
            sold: d.board.roomsSoldTonight,
            total: d.board.roomsAvailable,
          })}
          testId="occupancy-tonight"
        />
        <Stat
          className="hidden lg:flex"
          label={t("revenueToday")}
          value={money(d.board.revenueTodayMinor, cur, locale)}
          hint={
            revDelta === null
              ? undefined
              : tt("vsLastWeek", {
                  delta: signed(revDelta >= 0 ? "+" : "−", `${Math.abs(revDelta)}%`, locale),
                  weekday: weekdayLastWeek,
                })
          }
        />
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-5">
          {showOps ? (
            <Card
              title={t("needsYou")}
              data-testid="action-queue"
              actions={
                <span className="text-xs text-muted">{t("things", { n: mine.length })}</span>
              }
            >
              {mine.length === 0 ? <EmptyState title={t("queueEmpty")} className="py-2" /> : null}
              <ul className="flex flex-col" data-testid="alerts-widget">
                {mine.map((n) => (
                  <li
                    key={n.key}
                    className="flex items-center justify-between gap-3 border-b border-border/70 py-3 last:border-b-0"
                    data-testid={n.alert ? "alert-row" : undefined}
                  >
                    <Link href={n.href} className="min-w-0 flex-1 text-sm lg:pointer-events-none">
                      <span className="block font-semibold">{n.title}</span>
                      {n.sub ? (
                        <span className="line-clamp-2 text-xs text-muted">{n.sub}</span>
                      ) : null}
                    </Link>
                    <LinkButton href={n.href} size="sm" className="hidden shrink-0 lg:inline-flex">
                      {n.cta}
                    </LinkButton>
                    <span className="text-lg text-muted lg:hidden" aria-hidden="true">
                      ›
                    </span>
                  </li>
                ))}
                {moreAlerts > 0 ? (
                  <li>
                    <Link
                      href="/alerts"
                      className="block pt-3 text-sm text-muted hover:text-foreground"
                    >
                      {t("moreAlerts", { n: moreAlerts })}
                    </Link>
                  </li>
                ) : null}
              </ul>
            </Card>
          ) : null}

          {worth && worth.cards.length > 0 ? (
            <Card
              title={topp("home")}
              actions={
                <Link
                  href="/opportunities"
                  className="text-xs font-semibold text-accent hover:underline"
                >
                  {topp("seeAll")}
                </Link>
              }
            >
              <NextIntlClientProvider
                locale={locale}
                messages={{ opportunities: messages.opportunities }}
              >
                <OpportunityCards cards={worth.cards} today={worth.today} compact />
              </NextIntlClientProvider>
            </Card>
          ) : null}

          {arrivals ? (
            <Card title={t("arrivingToday")}>
              {arrivals.rows.length === 0 ? (
                <EmptyState title={t("noArrivalsToday")} className="py-1" />
              ) : (
                <ul className="flex flex-col">
                  {arrivals.rows.map((r) => {
                    const x = detailsFor.get(r.id);
                    const late = x?.arrivalTime && x.arrivalTime >= "20:00";
                    return (
                      <li
                        key={r.id}
                        className="flex items-center justify-between gap-3 border-b border-border/70 py-3 text-sm last:border-b-0"
                      >
                        <span className="min-w-0">
                          <Link
                            href={`/reservations/${r.id}`}
                            className="font-semibold hover:underline"
                          >
                            <bdi>{r.guestName}</bdi>
                          </Link>
                          <span className="block truncate text-xs text-muted">
                            <Dots
                              parts={[
                                r.propertyTitle,
                                channelName(r.otaName),
                                x && x.adults > 0 ? tt("adults", { n: x.adults }) : null,
                              ]}
                            />
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                          {x?.arrivalTime ? (
                            <Chip size="sm" color={late ? "info" : "default"}>
                              {late
                                ? tt("late", { time: x.arrivalTime.slice(0, 5) })
                                : tt("from", { time: x.arrivalTime.slice(0, 5) })}
                            </Chip>
                          ) : null}
                          {r.mappingState !== "mapped" || r.unassignedRooms > 0 ? (
                            <Chip color="warning" size="sm">
                              {t("needsRoomChip")}
                            </Chip>
                          ) : null}
                          {x?.formDone ? (
                            <Chip color="success" size="sm">
                              {tt("formDone")}
                            </Chip>
                          ) : null}
                          {r.balanceMinor > 0 ? (
                            <Chip color="warning" size="sm">
                              {tt("due", { amount: money(r.balanceMinor, r.currency, locale) })}
                            </Chip>
                          ) : null}
                          {x?.codeSent ? (
                            <Chip color="success" size="sm">
                              {tt("codeSent")}
                            </Chip>
                          ) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          ) : null}
        </div>

        <div className="flex flex-col gap-5">
          {activity ? (
            <Card
              title={t("activity")}
              actions={
                <Link
                  href="/reservations?view=modified_since_yesterday"
                  className="text-xs font-semibold text-accent hover:underline"
                >
                  {tt("all")}
                </Link>
              }
            >
              {activity.length === 0 ? (
                <p className="text-sm text-muted">{t("nothingYet")}</p>
              ) : (
                <ul className="flex flex-col">
                  {activity.map((a, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-3 border-b border-border/70 py-2.5 text-sm last:border-b-0"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                          a.tone === "danger"
                            ? "bg-danger"
                            : a.tone === "warning"
                              ? "bg-badge"
                              : "bg-accent",
                        )}
                      />
                      <Link href={a.href} className="min-w-0 flex-1 hover:underline">
                        {a.lead ? (
                          <strong className="font-semibold">
                            <bdi>{a.lead}</bdi>
                          </strong>
                        ) : null}{" "}
                        {a.text}
                        <span className="block truncate text-xs text-muted">
                          <Dots parts={a.sub} />
                        </span>
                      </Link>
                      <span className="shrink-0 text-xs text-muted tabular-nums">{when(a.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}

          <Card title={t("next7")}>
            <div className="grid grid-cols-7 gap-2" data-testid="next7">
              {d.next7.map((n) => {
                const occ = n.occupancyBps ?? 0;
                return (
                  <div key={n.date} className="flex flex-col items-center gap-1.5 text-xs">
                    <span className="text-muted">{weekday(n.date)}</span>
                    <div className="flex h-16 w-full items-start">
                      <div
                        className={cn(
                          "w-full rounded-md",
                          n.occupancyBps === null
                            ? "bg-default"
                            : occ < 5000
                              ? "bg-accent/45"
                              : "bg-accent",
                        )}
                        style={{ height: `${Math.max(12, occ / 100)}%` }}
                        title={`${dayLabel(n.date, locale)}: ${percent(n.occupancyBps === null ? null : occ / 10_000, { locale })}`}
                      />
                    </div>
                    <span className="font-semibold tabular-nums">
                      {percent(n.occupancyBps === null ? null : occ / 10_000, { locale })}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-sm text-muted">
              {softText}{" "}
              {opens(rights, "/calendar") ? (
                <Link href="/calendar" className="font-semibold text-accent hover:underline">
                  {tt("openCalendar")}
                </Link>
              ) : null}
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}

function shiftDays(iso: string, n: number): string {
  const x = new Date(`${iso}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

function SyncPill({
  issues,
  issuesText,
  okText,
  href,
}: {
  issues: number;
  issuesText: string;
  okText: string;
  /** Null for whoever the page behind it is closed to. */
  href: string | null;
}) {
  const pill = (
    <Chip color={issues > 0 ? "warning" : "success"}>{issues > 0 ? issuesText : okText}</Chip>
  );
  return href ? <Link href={href}>{pill}</Link> : pill;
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
