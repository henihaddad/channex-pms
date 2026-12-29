import { asSystem, ofItsPlaces, rawRows, sql } from "@pms/db";
import { container } from "./container";

export interface OnboardingTrack {
  key: string;
  /** Steps of this track, in the order they happen. */
  steps: Array<{ key: string; done: boolean; href: string; minutes: number }>;
  done: boolean;
  /** False while an earlier track is unfinished. */
  unlocked: boolean;
}

/**
 * Time-to-first-value programme (spec 12 §12.3): the steps between signing up and a place that
 * sells by itself, or null once every one of them is done. Tracks run in order: a later one
 * unlocks when the one before it is complete, so a new account is never shown twelve things at
 * once. Only Today shows it, so only Today asks.
 */
export async function onboarding(orgId: string): Promise<OnboardingTrack[] | null> {
  const c = await container();
  const [steps] = await asSystem(c.db.db, orgId, (tx) =>
    rawRows<{
      properties: number;
      channels: number;
      live: number;
      editedRates: boolean;
      directChannels: number;
      owners: number;
      templates: number;
      automations: number;
      cleaners: number;
      ways: number;
    }>(
      tx,
      sql`select
        (select count(*)::int from property where org_id = ${orgId} and archived_at is null) as properties,
        (select count(*)::int from channel_connection where org_id = ${orgId} and archived_at is null and adapter_code <> 'direct') as channels,
        (select count(*)::int from property where org_id = ${orgId} and state = 'live') as live,
        exists (select 1 from rate_day where ${ofItsPlaces(orgId)} and source not in ('seed', 'airbnb_import', 'taken_over', 'taken_over_shut')) as "editedRates",
        (select count(*)::int from channel_connection where org_id = ${orgId} and adapter_code = 'direct' and archived_at is null) as "directChannels",
        (select count(*)::int from owner where org_id = ${orgId} and archived_at is null) as owners,
        (select count(*)::int from message_template where org_id = ${orgId} and archived_at is null) as templates,
        (select count(*)::int from automation_rule where org_id = ${orgId} and enabled and archived_at is null) as automations,
        (select count(*)::int from "grant" where org_id = ${orgId} and role_key = 'cleaner' and revoked_at is null) as cleaners,
        (select count(*)::int from way_in where org_id = ${orgId}) as ways`,
    ),
  );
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
        { key: "rates", done: steps?.editedRates === true, href: "/calendar", minutes: 5 },
        { key: "engine", done: n(steps?.directChannels) > 0, href: "/booking-engine", minutes: 3 },
        { key: "owner", done: n(steps?.owners) > 0, href: "/owners", minutes: 3 },
      ],
      done: false,
      unlocked: false,
    },
    {
      key: "automate",
      steps: [
        { key: "doors", done: n(steps?.ways) > 0, href: "/properties/getting-in", minutes: 2 },
        { key: "template", done: n(steps?.templates) > 0, href: "/inbox/templates", minutes: 4 },
        {
          key: "automation",
          done: n(steps?.automations) > 0,
          href: "/inbox/automation",
          minutes: 4,
        },
        { key: "crew", done: n(steps?.cleaners) > 0, href: "/operations/crews", minutes: 3 },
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
  return tracks.every((t) => t.done) ? null : tracks;
}
