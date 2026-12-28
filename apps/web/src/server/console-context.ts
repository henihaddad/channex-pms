import { cache } from "react";
import {
  asSystem,
  DrizzleOperatorRepository,
  rawRows,
  sql,
  withoutTenant,
  type Leaving,
} from "@pms/db";
import { consoleAccess, leavingUntil, stateHere, type TenantState } from "@pms/core";
import { container } from "./container";
import { currentImpersonation, currentOperator } from "./operator";

export interface ConsoleContext {
  state: TenantState;
  access: "full" | "billing_only";
  /** Whoever is leaving: the last day on which nothing is deleted yet (spec 12 §12.3). */
  leavingUntil: string | null;
  announcements: Array<{ id: string; title: string; body: string; level: string }>;
  impersonation: { orgName: string; expiresAt: string } | null;
  isOperator: boolean;
  /**
   * Time-to-first-value programme (spec 12 §12.3); null once every track is done.
   * Tracks run in order: a later one unlocks when the one before it is complete, so a
   * new account is never shown twelve things at once.
   */
  onboarding: OnboardingTrack[] | null;
  /**
   * What the header's upgrade pill needs: the plan and, during the trial, the days left.
   * Null when self-hosted: there are no plans, so nothing is tried out (`stateHere`).
   */
  plan: { key: string; name: string; trialDaysLeft: number | null } | null;
}

export interface OnboardingTrack {
  key: string;
  /** Steps of this track, in the order they happen. */
  steps: Array<{ key: string; done: boolean; href: string; minutes: number }>;
  done: boolean;
  /** False while an earlier track is unfinished. */
  unlocked: boolean;
}

/**
 * Everything the console shell shows above the page: state banners, announcements, the checklist.
 * The reads are independent, so they run side by side; `cache` makes the layout and the page share
 * one load per request.
 */
export const consoleContext = cache(async (orgId: string): Promise<ConsoleContext> => {
  const c = await container();
  // a trial ends on one day for every customer: the day of the sweep that ends it
  // eslint-disable-next-line no-restricted-syntax
  const today = c.clock.today("UTC").toString();
  const orgRead = withoutTenant(c.db.db, async (tx) => {
    // one transaction for the global reads: the org's state, its announcements, its plan
    const [row] = await rawRows<{ state: TenantState; leaving: Leaving | null }>(
      tx,
      sql`select state, settings->'leaving' as leaving from organization where id = ${orgId}`,
    );
    const announcements = await new DrizzleOperatorRepository(tx).activeAnnouncementsFor(orgId);
    // the trial ends on the subscription's date, or the starter plan's trial length after sign-up
    // (the same rule as the expireTrials sweep in @pms/jobs)
    const [sub] = await rawRows<{
      key: string | null;
      name: string | null;
      days_left: number | null;
    }>(
      tx,
      sql`select p.key, p.name,
            (coalesce(s.trial_ends_on, (o.created_at::date + (select trial_days from plan where key = 'starter')))
              - ${today}::date)::int as days_left
          from organization o left join subscription s on s.org_id = o.id left join plan p on p.id = s.plan_id
          where o.id = ${orgId}`,
    );
    return { org: row ?? { state: "trial" as const, leaving: null }, announcements, sub };
  });
  const stepsRead = asSystem(c.db.db, orgId, (tx) =>
    rawRows<{
      properties: number;
      channels: number;
      live: number;
      editedRates: number;
      directChannels: number;
      owners: number;
      templates: number;
      automations: number;
      crews: number;
    }>(
      tx,
      sql`select
        (select count(*)::int from property where org_id = ${orgId} and archived_at is null) as properties,
        (select count(*)::int from channel_connection where org_id = ${orgId} and archived_at is null and adapter_code <> 'direct') as channels,
        (select count(*)::int from property where org_id = ${orgId} and state = 'live') as live,
        (select count(*)::int from (select 1 from rate_day where org_id = ${orgId} and source not in ('seed', 'airbnb_import') limit 1) x) as "editedRates",
        (select count(*)::int from channel_connection where org_id = ${orgId} and adapter_code = 'direct' and archived_at is null) as "directChannels",
        (select count(*)::int from owner where org_id = ${orgId} and archived_at is null) as owners,
        (select count(*)::int from message_template where org_id = ${orgId}) as templates,
        (select count(*)::int from automation_rule where org_id = ${orgId}) as automations,
        (select count(*)::int from crew where org_id = ${orgId} and archived_at is null) as crews`,
    ),
  );
  const [{ org, announcements, sub }, [steps], imp, operator] = await Promise.all([
    orgRead,
    stepsRead,
    currentImpersonation(),
    currentOperator(),
  ]);
  const state = stateHere(org.state, c.hosted);
  const providerConfigured = Boolean(process.env.CHANNEX_API_KEY) || c.fake !== undefined;
  const n = (v: number | undefined) => Number(v ?? 0);
  const tracks: OnboardingTrack[] = [
    {
      key: "connect",
      steps: [
        ...(providerConfigured
          ? []
          : [{ key: "provider", done: false, href: "/sync-health", minutes: 5 }]),
        { key: "property", done: n(steps?.properties) > 0, href: "/properties/new", minutes: 3 },
        { key: "live", done: n(steps?.live) > 0, href: "/properties", minutes: 5 },
        { key: "channel", done: n(steps?.channels) > 0, href: "/channels", minutes: 2 },
      ],
      done: false,
      unlocked: true,
    },
    {
      key: "sell",
      steps: [
        { key: "rates", done: n(steps?.editedRates) > 0, href: "/calendar", minutes: 5 },
        { key: "engine", done: n(steps?.directChannels) > 0, href: "/booking-engine", minutes: 3 },
        { key: "owner", done: n(steps?.owners) > 0, href: "/owners", minutes: 3 },
      ],
      done: false,
      unlocked: false,
    },
    {
      key: "automate",
      steps: [
        { key: "template", done: n(steps?.templates) > 0, href: "/inbox/templates", minutes: 4 },
        {
          key: "automation",
          done: n(steps?.automations) > 0,
          href: "/inbox/automation",
          minutes: 4,
        },
        { key: "crew", done: n(steps?.crews) > 0, href: "/operations/crews", minutes: 3 },
      ],
      done: false,
      unlocked: false,
    },
  ];
  let previousDone = true;
  for (const t of tracks) {
    t.done = t.steps.every((x) => x.done);
    t.unlocked = previousDone;
    previousDone = previousDone && t.done;
  }
  return {
    plan:
      state === "trial"
        ? {
            key: sub?.key ?? "trial",
            name: sub?.name ?? "Trial",
            trialDaysLeft: Math.max(0, sub?.days_left ?? 0),
          }
        : sub?.key
          ? { key: sub.key, name: sub.name ?? sub.key, trialDaysLeft: null }
          : null,
    state,
    access: consoleAccess(org.state, { hosted: c.hosted, leftFrom: org.leaving?.from }),
    leavingUntil: org.leaving && leavingUntil(org.leaving.since),
    announcements,
    impersonation: imp ? { orgName: imp.orgName, expiresAt: imp.expiresAt } : null,
    isOperator: operator !== null,
    onboarding: tracks.every((t) => t.done) ? null : tracks,
  };
});
