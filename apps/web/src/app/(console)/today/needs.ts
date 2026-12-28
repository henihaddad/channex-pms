import { channelName } from "@/lib/channels";
import { day, dotted, elapsed, money } from "@/lib/format";
import { listWords } from "@/lib/nights";
import type { TodayView } from "@/server/today";

/** One thing that needs a person: what it is, which booking, owner or listing, and where to fix it. */
export interface Need {
  key: string;
  title: string;
  sub: string;
  href: string;
  cta: string;
  /** Something is going wrong now: a guest without a bed, a channel that stopped. */
  urgent: boolean;
  alert?: boolean;
}

/** What both `getTranslations("dashboard.t")` and a test can do. */
export type Say = (key: string, values?: Record<string, string | number>) => string;
type Alert = TodayView["alerts"][number];

const NAMED = 2;

/**
 * What needs a person today (spec 11 §11.2), the urgent first. Problems only: chances to earn
 * more have their own card. One row per kind of alert, however many listings raised it, and none
 * for an alert that repeats a row that is here anyway.
 */
export function needsOf(
  d: Pick<TodayView, "queue" | "details" | "inbox" | "alerts" | "today" | "toGiveBack">,
  say: Say,
  alertText: (a: Alert) => { title: string; detail: string },
  locale: string,
  now = new Date(),
): Need[] {
  const { queue: q, details: det, inbox } = d;
  const needs: Need[] = [];
  const add = (key: string, title: string, sub: string, href: string, urgent = false) =>
    needs.push({ key, title, sub, href, urgent, cta: say(`need.cta.${key}`) });
  const stay = (b: { propertyTitle: string; arrivalDate: string; nights: number }) =>
    say("need.unmappedSub", {
      property: b.propertyTitle,
      day: day(b.arrivalDate, locale),
      nights: b.nights,
    });

  if (q.unmapped > 0 && det.unmapped)
    add(
      "unmapped",
      q.unmapped === 1
        ? say("need.unmapped", { channel: channelName(det.unmapped.channel) })
        : say("need.unmappedMore", { n: q.unmapped }),
      stay(det.unmapped),
      "/reservations/unmapped",
      true,
    );
  const refused = q.failedCells + q.conflictedCells;
  const alerts = alertNeeds(d.alerts, refused > 0, say, alertText, locale);
  needs.push(...alerts.filter((n) => NO_BED.includes(n.key)));
  if (inbox.breaching > 0)
    add(
      "breaching",
      say("need.breaching", { n: inbox.breaching }),
      det.oldestBreachingSince
        ? say("need.breachingSub", { ago: elapsed(det.oldestBreachingSince, now, locale) })
        : "",
      "/inbox?view=breaching_sla",
      true,
    );
  const { count: open, first: changeover } = det.changeoverNoCleaner;
  if (open > 0)
    add(
      "changeover",
      open === 1 ? say("need.changeover") : say("need.changeoverMore", { n: open }),
      changeover
        ? say("need.changeoverSub", {
            property: changeover.propertyTitle,
            from: changeover.from,
            to: changeover.to,
          })
        : "",
      "/operations",
      true,
    );
  if (refused > 0)
    add(
      "failedSync",
      say("need.failedSync", { n: refused }),
      say("need.failedSyncSub"),
      "/sync-health",
      true,
    );
  if (q.unackedRevisions > 0)
    add(
      "unacked",
      say("need.unacked", { n: q.unackedRevisions }),
      say("need.unackedSub"),
      "/sync-health",
      true,
    );

  needs.push(...alerts.filter((n) => n.urgent && !NO_BED.includes(n.key)));

  if (q.unassignedArrivals > 0 && det.unassigned)
    add(
      "unassigned",
      say("need.unassigned", { n: q.unassignedArrivals }),
      stay(det.unassigned),
      "/reservations?view=unassigned",
    );
  if (q.expiringCards > 0)
    add(
      "expiringCards",
      say("need.expiringCards", { n: q.expiringCards }),
      say("need.expiringCardsSub"),
      "/reservations?view=payment_action_needed",
    );
  const [back] = d.toGiveBack.rows;
  if (back)
    add(
      "giveBack",
      d.toGiveBack.total === 1
        ? say("need.giveBack", { amount: money(back.amountMinor, back.currency, locale) })
        : say("need.giveBackMore", { n: d.toGiveBack.total }),
      dotted(
        locale,
        back.guest ?? back.reference,
        back.property,
        back.why === "paid_too_much" ? null : say(`need.giveBackWhy.${back.why}`),
      ),
      d.toGiveBack.total === 1 ? `/reservations/${back.bookingId}#money` : "/financials#guests-owe",
    );
  const { count: failed, first: payout } = det.failedPayouts;
  if (failed > 0 && payout)
    add(
      "payout",
      failed === 1
        ? say("need.payout", { owner: payout.ownerName })
        : say("need.payoutMore", { n: failed }),
      say("need.payoutSub", {
        amount: money(payout.amountMinor, payout.currency, locale),
        reason: payout.reason ?? say("need.payoutNoReason"),
      }),
      "/owners/payouts",
    );
  if (inbox.breaching === 0 && inbox.needsReply > 0)
    add(
      "needsReply",
      say("need.needsReply", { n: inbox.needsReply }),
      say("need.needsReplySub"),
      "/inbox",
    );
  needs.push(...alerts.filter((n) => !n.urgent));
  const { count: drafts, first: statement } = det.statementsToReview;
  if (drafts > 0 && statement)
    add(
      "statement",
      drafts === 1
        ? say("need.statement", {
            owner: statement.ownerName,
            period: monthOf(statement.periodFrom, locale),
          })
        : say("need.statementMore", { n: drafts }),
      statement.netDueMinor === null || drafts > 1
        ? ""
        : say("need.statementSub", {
            amount: money(statement.netDueMinor, statement.currency, locale),
          }),
      drafts === 1 ? `/owners/statements/${statement.statementId}` : "/owners/statements",
    );
  if (q.openDisputes > 0)
    add("disputes", say("need.disputes", { n: q.openDisputes }), "", "/owners/statements");
  return needs;
}

/**
 * Somebody is on the way and has no bed, or is on the way and the calendar does not know it:
 * nothing else can wait less.
 */
const NO_BED = [
  "alert-double_booking",
  "alert-booked_while_closed",
  "alert-booking_not_taken",
  "alert-bookings_taken_elsewhere",
];

/** Alerts another row or card already stands for. */
const SAID_ELSEWHERE = ["low_occupancy", "sla_breaches", "unacked_bookings"];

function alertNeeds(
  all: readonly Alert[],
  syncSaid: boolean,
  say: Say,
  text: (a: Alert) => { title: string; detail: string },
  locale: string,
): Need[] {
  const byType = new Map<string, Alert[]>();
  for (const a of all) {
    if (SAID_ELSEWHERE.includes(a.type) || (syncSaid && a.type === "sync_degraded")) continue;
    byType.set(a.type, [...(byType.get(a.type) ?? []), a]);
  }
  return [...byType].map(([type, alerts]) => {
    const [first] = alerts as [Alert, ...Alert[]];
    const places = [...new Set(alerts.flatMap((a) => (a.propertyTitle ? [a.propertyTitle] : [])))];
    const named = places.slice(0, places.length > NAMED + 1 ? NAMED : NAMED + 1);
    const rest = places.length - named.length;
    const where = listWords(rest > 0 ? [...named, say("need.more", { n: rest })] : named, locale);
    const several = alerts.length > 1;
    return {
      key: `alert-${type}`,
      title: several ? say(`need.alert.${type}`, { n: alerts.length }) : text(first).title,
      sub: where || text(first).detail,
      href: several ? "/alerts" : first.link,
      cta: say(several ? "need.cta.alerts" : "need.cta.alert"),
      urgent: alerts.some((a) => a.severity === "critical"),
      alert: true,
    };
  });
}

const monthOf = (iso: string, locale: string): string =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));
