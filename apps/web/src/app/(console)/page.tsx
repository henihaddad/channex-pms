import Link from "@/components/link";
import { Suspense, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import type { GuestOwing } from "@pms/jobs";
import { ClientMessages } from "@/components/client-messages";
import { WorthDoing, WorthDoingLoading } from "@/components/opportunities/worth-doing";
import { Activity } from "@/components/today/activity";
import { NeedsYou, type LinkNeed } from "@/components/today/needs-you";
import { GuestsToday } from "@/components/today/stays";
import { Week } from "@/components/today/week";
import { Card, Chip, LinkButton, PageHeader, Stat } from "@/components/ui";
import { redirect } from "next/navigation";
import { guard } from "@/server/guard";
import { myHome } from "@/server/home";
import { myRights } from "@/server/my-rights";
import { currentOrgId, currentSession } from "@/server/session";
import { onboarding } from "@/server/onboarding";
import { currentUserProfile, memberships } from "@/server/auth-flows";
import type { DoorsNeed } from "@/server/getting-in";
import type { RequestsNeed } from "@/server/requests";
import type { ClashNeed, TodayView } from "@/server/today";
import { alertText } from "@/lib/alert-text";
import { clashNames } from "@/lib/clash";
import {
  day,
  elapsed,
  exactMoney,
  listed,
  money,
  nightRuns,
  percent,
  signed,
  stay,
  timeLeft,
  written,
} from "@/lib/format";
import { payoutReason } from "@/lib/payout-reason";
import { placeName } from "@/lib/place";
import { FirstRun } from "./first-run";
import { startLabels } from "./start-labels";
import { loadTodayAction } from "./today.actions";

/**
 * Today (spec 11 §11.2a): the day's four numbers, then what needs a person, each with its fix
 * worked out and one press away, who comes and goes, the week ahead and what happened since
 * yesterday. Before the first property is live the page is the first-run checklist instead. The
 * month's KPIs live on Reports.
 */
export async function generateMetadata() {
  const t = await getTranslations("nav");
  return { title: t("dashboard") };
}

export default async function TodayPage() {
  // signing in, an accepted invitation and a pasted address all come here: a cleaner's work, an
  // owner's places are elsewhere (spec 02 §2.2)
  const home = await myHome();
  if (home !== "/") redirect(home);
  // independent reads in one round; the session, org and context are cached from the layout
  const [t, tt, tn, locale, d, session, orgId, rights] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    getTranslations("nav"),
    getLocale(),
    guard(() => loadTodayAction()),
    currentSession(),
    currentOrgId(),
    myRights(),
  ]);
  if (!session) throw new Error("no session");
  const [orgs, me, setup] = await Promise.all([
    memberships(session.userId),
    currentUserProfile(session.userId),
    orgId ? onboarding(orgId) : null,
  ]);
  const org = orgs.find((o) => o.orgId === orgId) ?? orgs[0];
  const connect = setup?.find((tr) => tr.key === "connect");
  const firstRun = Boolean(connect && !connect.done) && !d.numbers.anyBooking;
  const firstName = (me?.name ?? "").trim().split(/\s+/)[0] ?? "";

  const inWords = (iso: string): string =>
    written(
      new Date(`${iso}T12:00:00Z`),
      { weekday: "long", day: "numeric", month: "long" },
      locale,
    );
  const place = d.numbers.city ?? org?.name ?? "";
  const broken = (d.sync?.places ?? []).reduce((n, p) => n + p.refused + p.different, 0);
  const showOps = d.role !== "viewer";
  const needsYou = (links: LinkNeed[], below: ReactNode = null) => (
    <ClientMessages
      namespaces={["today", "replies", "inbox.file", "smartPricing.step", "holidays", "doors"]}
    >
      <div className="flex flex-col gap-5">
        <NeedsYou
          view={d}
          links={links.slice(0, LINKS_HERE)}
          more={Math.max(0, links.length - LINKS_HERE)}
        />
        {below}
      </div>
    </ClientMessages>
  );

  const header = (
    <PageHeader title={tn("dashboard")} titleOnPhone={false}>
      <div className="-mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {tt("dateLine", { date: inWords(d.today), place })}
          <span className="sr-only">{t("welcome", { name: org?.name ?? "" })}</span>
          {d.otherDays.length > 0 ? (
            <span className="mt-0.5 block" data-testid="other-day">
              {d.otherDays
                .map((o) =>
                  tt("otherDay", {
                    n: o.listings,
                    when: o.today > d.today ? "later" : "earlier",
                    day: inWords(o.today),
                  }),
                )
                .join(" ")}{" "}
              {tt("dayOfMost")}
            </span>
          ) : null}
        </p>
        <SyncPill
          issues={broken}
          issuesText={tt("need.failedSync", { n: broken })}
          okText={
            d.numbers.lastSyncAt
              ? tt("syncedAgo", { ago: elapsed(d.numbers.lastSyncAt, new Date(d.now), locale) })
              : tt("noChannel")
          }
        />
      </div>
    </PageHeader>
  );

  if (firstRun && setup) {
    const tob = await getTranslations("onboarding");
    const L = startLabels(tob);
    // the first guest does not wait until the calendar is live
    const asked = d.requests !== null || (d.guests?.waiting ?? 0) > 0;
    return (
      <div className="flex flex-col gap-5" data-testid="dashboard" data-role={d.role}>
        {header}
        {asked ? needsYou(await linkNeeds(d, locale)) : null}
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

  const n = d.numbers;
  const tonight = n.nights[0];
  const [main] = n.revenue;
  const delta =
    main && n.revenue.length === 1 && main.lastWeekMinor > 0
      ? Math.round(((main.minor - main.lastWeekMinor) / main.lastWeekMinor) * 100)
      : null;

  return (
    <div className="flex flex-col gap-5" data-testid="dashboard" data-role={d.role}>
      {header}
      {showOps ? (
        <section
          className="grid grid-cols-2 gap-3 lg:grid-cols-4"
          data-testid="today-board"
          aria-label={t("today")}
        >
          <Stat
            href="/reservations?view=arrivals_today"
            label={t("arrivals")}
            value={String(n.arrivals)}
            hint={n.arrivals > 0 ? tt("formsDone", { n: n.formsDone }) : undefined}
          />
          <Stat
            href="/reservations?view=departures_today"
            label={t("departures")}
            value={String(n.departures)}
            hint={n.changeovers > 0 ? tt("changeovers", { n: n.changeovers }) : undefined}
          />
          <Stat
            className="hidden lg:flex"
            label={t("occupancyTonight")}
            value={percent(tonight && tonight.rooms > 0 ? tonight.sold / tonight.rooms : null, {
              locale,
            })}
            hint={t("unitsTonight", { sold: tonight?.sold ?? 0, total: tonight?.rooms ?? 0 })}
            testId="occupancy-tonight"
          />
          <Stat
            className="hidden lg:flex"
            label={t("revenueToday")}
            value={
              n.revenue.length === 0
                ? "—"
                : n.revenue.map((r) => money(r.minor, r.currency, locale)).join(" + ")
            }
            hint={
              delta === null
                ? undefined
                : tt("vsLastWeek", {
                    delta: signed(
                      delta,
                      percent(Math.abs(delta), { ratio: false, locale }),
                      locale,
                    ),
                    weekday: weekday(d.today, locale),
                  })
            }
          />
        </section>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {showOps
          ? needsYou(
              await linkNeeds(d, locale),
              d.stays ? (
                <GuestsToday stays={d.stays} today={d.today} canCheckIn={d.can.checkIn} />
              ) : null,
            )
          : null}
        <div className="flex flex-col gap-5">
          <Week nights={n.nights} />
          {rights.may("ari:update_restriction") ? (
            <Suspense fallback={<WorthDoingLoading />}>
              <WorthDoing />
            </Suspense>
          ) : null}
          <Activity rows={d.activity} today={d.today} zone={d.zone} />
        </div>
      </div>
    </div>
  );
}

/** Beyond these, the rest of the list is one press away on the alerts page. */
const LINKS_HERE = 6;

const weekday = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));

/**
 * Somebody is on their way and the calendar does not know it, or did not until we looked: that
 * comes right behind two guests for one room (spec 05 BK-10, BK-11).
 */
const UNREAD = "booking_not_taken";
const LATE = "bookings_taken_elsewhere";

/** What is settled on a page of its own, each saying which owner, card or place it means. */
async function linkNeeds(d: TodayView, locale: string): Promise<LinkNeed[]> {
  const [tn, ta, to] = await Promise.all([
    getTranslations("dashboard.t.need"),
    getTranslations("alertsPage"),
    getTranslations("owners"),
  ]);
  const { payouts, statements, unacked, disputes, expiringCards } = d.elsewhere;
  const needs: LinkNeed[] = await clashNeeds(d.clashes, locale);
  const alertNeed = (a: TodayView["alerts"][number]): LinkNeed => {
    const { title, detail } = alertText(a, ta, locale);
    return {
      key: `alert-${a.id}`,
      id: "alert",
      title,
      sub: detail,
      href: a.link,
      cta: tn("cta.alert"),
    };
  };
  for (const a of d.alerts.filter((x) => x.type === UNREAD || x.type === LATE))
    needs.push({
      ...alertNeed(a),
      first: true,
      ...(a.type === UNREAD ? { tone: "danger", cta: tn("cta.missing") } : {}),
    });
  if (d.requests) needs.push(await requestNeed(d.requests, locale));
  if (d.doors) needs.push(...(await doorNeeds(d.doors, d.today, locale)));
  if (d.owing.first) needs.push(await owingNeed(d.owing, d.owing.first, locale));
  if (payouts.first)
    needs.push({
      key: "payout",
      title:
        payouts.count === 1
          ? tn("payout", { owner: payouts.first.owner })
          : tn("payoutMore", { n: payouts.count }),
      sub: tn("payoutSub", {
        amount: money(payouts.first.amountMinor, payouts.first.currency, locale),
        reason: payouts.first.reason
          ? payoutReason(payouts.first.reason, to)
          : tn("payoutNoReason"),
      }),
      href: "/owners/payouts",
      cta: tn("cta.payout"),
    });
  if (unacked > 0)
    needs.push({
      key: "unacked",
      title: tn("unacked", { n: unacked }),
      sub: tn("unackedSub"),
      href: "/sync-health",
      cta: tn("cta.unacked"),
    });
  if (expiringCards > 0)
    needs.push({
      key: "expiringCards",
      title: tn("expiringCards", { n: expiringCards }),
      sub: tn("expiringCardsSub"),
      href: "/reservations?view=payment_action_needed",
      cta: tn("cta.expiringCards"),
    });
  if (disputes > 0)
    needs.push({
      key: "disputes",
      title: tn("disputes", { n: disputes }),
      sub: "",
      href: "/owners/statements",
      cta: tn("cta.disputes"),
    });
  if (statements.first) {
    const st = statements.first;
    const period = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      month: "long",
      timeZone: "UTC",
    }).format(new Date(`${st.from}T12:00:00Z`));
    needs.push({
      key: "statement",
      title:
        statements.count === 1
          ? tn("statement", { period, owner: st.owner })
          : tn("statementMore", { n: statements.count }),
      sub:
        st.netDueMinor === null || statements.count > 1
          ? ""
          : tn("statementSub", { amount: money(st.netDueMinor, st.currency, locale) }),
      href: statements.count === 1 ? `/owners/statements/${st.id}` : "/owners/statements",
      cta: tn("cta.statement"),
    });
  }
  for (const a of d.alerts.filter((x) => x.type !== UNREAD && x.type !== LATE))
    needs.push({ ...alertNeed(a), alert: true });
  return needs;
}

/** Guests who should have paid, and nothing that happens by itself will bring it (spec 10 §10.4d). */
async function owingNeed(
  { count: n, all }: TodayView["owing"],
  first: GuestOwing,
  locale: string,
): Promise<LinkNeed> {
  const [t, say] = await Promise.all([
    getTranslations("dashboard.t.need"),
    getTranslations("whoseTurn"),
  ]);
  const { reference, guest, amountMinor, currency, propertyTitle, bookingId } = first;
  if (n > 1)
    return {
      key: "owing",
      title: t("owingMore", { n }),
      sub: t("owingMoreSub"),
      href: all,
      cta: t("cta.owingMore"),
    };
  return {
    key: "owing",
    title: t("owing", {
      guest: guest ?? reference,
      amount: exactMoney(amountMinor, currency, locale),
    }),
    sub: `${propertyTitle} · ${say(`why.${first.why ?? "asked"}`, { n: first.asks })}`,
    href: `/reservations/${bookingId}`,
    cta: t("cta.owing"),
  };
}

/** So many guests are named: more of them are a hotel's, and the number says more than the names. */
const NAMED = 3;

/** Rooms booked twice come before everything else, with whom to move and where to (spec 06 §6.2b). */
async function clashNeeds(clashes: readonly ClashNeed[], locale: string): Promise<LinkNeed[]> {
  if (clashes.length === 0) return [];
  const [tn, t, tr] = await Promise.all([
    getTranslations("dashboard.t.need.clash"),
    getTranslations("reservations.move.clash"),
    getTranslations("reservations"),
  ]);
  return clashes.map((c) => {
    const nights = nightRuns(c.nights, locale);
    const guests = new Set(c.stays.map((s) => s.bookingId ?? s.entryId));
    const names = listed(
      clashNames(c.stays, { guest: tr("guest"), from: (site) => t("guestOf", { site }) }),
      locale,
    );
    const calendar = c.stays.find((s) => s.link !== null)?.link;
    const places = new Set(c.stays.map((s) => placeName(s.propertyTitle, s.roomTypeTitle)));
    const what = c.kind === "closed" ? "closed" : guests.size > 1 ? "stays" : "alone";
    return {
      key: `clash-${c.key}`,
      id: "clash",
      first: true,
      tone: "danger",
      title: guests.size > NAMED ? t(c.kind, { by: c.by, nights }) : tn(what, { nights, names }),
      sub: [
        listed([...places], locale),
        c.way.kind === "free"
          ? tn("free", { name: c.move?.guest?.short ?? tr("guest"), place: c.way.place })
          : c.way.kind === "unknown"
            ? null
            : tn(c.way.kind),
      ]
        .filter((x) => x !== null)
        .join(" · "),
      href: c.move
        ? `/reservations/${c.move.bookingId}/move?room=${c.move.bookingRoomId}`
        : `/channels/calendars/${calendar?.id ?? ""}`,
      cta: t("bannerGo"),
    };
  });
}

/** Airbnb gives a day: who asks, for what, and how long is left (spec 09 §9.12). */
async function requestNeed({ count, first }: RequestsNeed, locale: string): Promise<LinkNeed> {
  const [tn, t] = await Promise.all([
    getTranslations("dashboard.t.need"),
    getTranslations("requests"),
  ]);
  const left = first.minutesLeft;
  const time = left !== null && left > 0 ? timeLeft(left, locale) : null;
  const facts = [
    first.from && first.to ? stay(first.from, first.to, locale) : null,
    first.worthMinor === null ? null : exactMoney(first.worthMinor, first.currency, locale),
    time ? t("left", { time }) : null,
  ];
  return {
    key: "requests",
    first: true,
    title:
      count === 1
        ? t(`wants.${first.kind}`, { guest: first.guest ?? t("someone"), place: first.place })
        : tn("requests", { n: count }),
    sub:
      count === 1
        ? facts.filter((x) => x !== null).join(" · ")
        : time
          ? tn("requestsFirst", { time })
          : "",
    href: "/reservations/requests",
    cta: tn("cta.requests"),
  };
}

/** A guest nobody can let in is the first thing of the day (spec 08 §8.4a). */
async function doorNeeds(d: DoorsNeed, today: string, locale: string): Promise<LinkNeed[]> {
  const tn = await getTranslations("dashboard.t.need");
  const needs: LinkNeed[] = [];
  const who = (x: { guest: string | null; arrivalDate: string }) => ({
    guest: x.guest ?? tn("someone"),
    day: day(x.arrivalDate, locale),
  });
  const [code] = d.toSet;
  if (code)
    needs.push({
      key: "codes",
      first: code.arrivalDate <= today,
      title: tn("codes", { n: d.toSet.length, ...who(code) }),
      sub: tn("codesSub", { ...who(code), place: placeName(code.propertyTitle, code.room) }),
      href: "/properties/getting-in",
      cta: tn("cta.codes"),
    });
  const [unsaid] = d.unsaid;
  if (unsaid)
    needs.push({
      key: "doors",
      first: unsaid.arrivalDate <= today,
      title: tn("doors", { n: d.unsaid.length, place: unsaid.propertyTitle }),
      sub: tn("doorsSub", who(unsaid)),
      href: `/properties/getting-in?propertyId=${unsaid.propertyId}`,
      cta: tn("cta.doors"),
    });
  const [old] = d.toTakeOff;
  if (old)
    needs.push({
      key: "old-codes",
      title: tn("oldCodes", { n: d.toTakeOff.length, ...who(old) }),
      sub: placeName(old.propertyTitle, old.room),
      href: "/properties/getting-in",
      cta: tn("cta.oldCodes"),
    });
  return needs;
}

function SyncPill({
  issues,
  issuesText,
  okText,
}: {
  issues: number;
  issuesText: string;
  okText: string;
}) {
  return (
    <Link href="/sync-health">
      <Chip color={issues > 0 ? "warning" : "success"}>{issues > 0 ? issuesText : okText}</Chip>
    </Link>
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
