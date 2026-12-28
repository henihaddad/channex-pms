import {
  cleanerLanguage,
  Id,
  type Clock,
  type Crypto,
  type DomainEvent,
  type Mailer,
} from "@pms/core";
import { asSystem, claimEvent, enqueueOutbox, rawRows, sql, type Db, type Tx } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { ringNotice } from "./phone.js";

export interface NoticeDeps {
  db: Db;
  clock: Clock;
  /** Opens the link of a cleaner who has no account. */
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  appUrl?: string;
}

/** Something one person of the team should hear about now (spec 09 §9.12). */
export interface TeamNotice {
  /** Has a wording in every console language (`packages/runtime/src/mail/copy.ts`). */
  kind: string;
  /** The person it is for, or null for whoever looks after the property. */
  to: string | null;
  propertyId?: string | null;
  /** Values for the wording. Property names, dates and times; never a guest's contact details. */
  params?: Record<string, string>;
  /** Where its button leads in the console. */
  path?: string;
  /** Plain English for a reader whose version has no wording for this kind. */
  text?: string;
  ref?: Record<string, unknown>;
  /** The same key twice is the same notice. */
  dedupeKey: string;
}

/** Queues a notice in the caller's transaction: it is sent only if what it tells about happened. */
export async function notifyTeam(
  tx: Tx,
  orgId: string,
  nowIso: string,
  notice: TeamNotice,
): Promise<void> {
  const { dedupeKey, ...payload } = notice;
  await enqueueOutbox(tx, {
    type: `notify.${notice.kind}`,
    orgId: orgId as Id,
    aggregate: { kind: "notification", id: Id.next() },
    payload,
    occurredAt: nowIso,
    dedupeKey: `notify:${notice.kind}:${dedupeKey}`,
  });
}

export interface Colleague {
  id: string;
  /** A cleaner with a link may have none. */
  email: string | null;
  name: string;
  locale: string;
  role: string | null;
  scope: string;
  /** The page of somebody without an account (spec 08 §8.7a), sealed. */
  link?: string | null;
}

/** For whoever cleans: worded in more languages than the console has. */
const FOR_CLEANERS: ReadonlySet<string> = new Set([
  "link",
  "task_new",
  "task_changed",
  "task_cancelled",
  "task_given_away",
  "guests_left",
  "cleans_tomorrow",
]);

/**
 * Who hears about it when nobody is named: the people closest to the work first, and the
 * owner of the account only when there is nobody else. One leak should not wake ten people.
 */
const NEAREST: Record<string, readonly (readonly string[])[]> = {
  statement_dispute: [["finance"], ["portfolio_manager"], ["org_admin", "org_owner"]],
  payout_failed: [["finance"], ["portfolio_manager"], ["org_admin", "org_owner"]],
  refund_by_hand: [["finance"], ["portfolio_manager"], ["org_admin", "org_owner"]],
  payment_unpaid: [["finance"], ["portfolio_manager"], ["org_admin", "org_owner"]],
  payment_by_hand: [["finance"], ["portfolio_manager"], ["org_admin", "org_owner"]],
  paid_too_late: [["finance"], ["portfolio_manager"], ["org_admin", "org_owner"]],
  turnover_escalation: [
    ["ops_coordinator"],
    ["property_manager"],
    ["portfolio_manager"],
    ["org_admin", "org_owner"],
  ],
  clean_declined: [
    ["ops_coordinator"],
    ["property_manager"],
    ["portfolio_manager"],
    ["org_admin", "org_owner"],
  ],
  problem_reported: [
    ["ops_coordinator"],
    ["property_manager"],
    ["portfolio_manager"],
    ["org_admin", "org_owner"],
  ],
};
const NEAREST_DEFAULT: readonly (readonly string[])[] = [
  ["property_manager", "ops_coordinator"],
  ["portfolio_manager"],
  ["org_admin", "org_owner"],
];

/** Pure: the people of the first circle that has anyone in it, each once. */
export function nearestTo(kind: string, colleagues: readonly Colleague[]): Colleague[] {
  for (const roles of NEAREST[kind] ?? NEAREST_DEFAULT) {
    const inRole = colleagues.filter((c) => c.role !== null && roles.includes(c.role));
    if (inRole.length === 0) continue;
    // someone given this very property knows it better than someone given all of them
    const close = inRole.filter((c) => c.scope !== "organization");
    const chosen = close.length > 0 ? close : inRole;
    return [...new Map(chosen.map((c) => [c.id, c])).values()];
  }
  return [];
}

async function recipients(
  tx: Tx,
  nowIso: string,
  kind: string,
  to: string | null,
  propertyId: string | null,
): Promise<Colleague[]> {
  if (to)
    return rawRows<Colleague>(
      tx,
      sql`select id, email, name, locale, null as role, 'person' as scope, null as link from "user" where id = ${to}
          union all
          select id, email, name, language, null, 'person', token_enc from cleaner
          where id = ${to} and archived_at is null`,
    );
  const rows = await rawRows<Colleague>(
    tx,
    sql`select u.id, u.email, u.name, u.locale, g.role_key as role, g.scope_type as scope
        from "grant" g join "user" u on u.id = g.subject_id
        where g.subject_type = 'user' and g.revoked_at is null
          and (g.expires_at is null or g.expires_at > ${nowIso})
          and (g.scope_type = 'organization'
            or (g.scope_type = 'property' and g.scope_id = ${propertyId}::uuid)
            or (g.scope_type = 'group' and exists (select 1 from property_group_membership m
                 where m.group_id = g.scope_id and m.property_id = ${propertyId}::uuid)))
        order by g.created_at, u.id`,
  );
  return nearestTo(kind, rows);
}

/** A worker that was away for longer does not wake people with what they have found out since. */
const STALE_MS = 2 * 86_400_000;
/** What was to be done this morning is no news in the evening. */
const STALE_BRIEF_MS = 6 * 3_600_000;

/**
 * Consumer of `notify.*` (spec 09 §9.12: OPS-3, OPS-4, PORT-2, AP-7): one mail per person, in their
 * language, and a ring for whoever has a phone that rings (§9.13). A failed send is retried by the
 * queue, and nobody who already got it gets it again: the claim is per person, and the mail
 * carries its own key.
 */
export async function deliverNotice(deps: NoticeDeps, event: DomainEvent): Promise<number> {
  const n = event.payload as Partial<Omit<TeamNotice, "dedupeKey">>;
  const kind = n.kind ?? event.type.replace(/^notify\./, "");
  const brief = kind === "morning_brief";
  const age = deps.clock.now().epochMilliseconds - Date.parse(event.occurredAt);
  if (age > (brief ? STALE_BRIEF_MS : STALE_MS)) {
    deps.log.warn({ kind, orgId: event.orgId, occurredAt: event.occurredAt }, "notice.stale");
    return 0;
  }
  const { people, template, params } = await asSystem(deps.db, event.orgId, async (tx) => {
    const propertyId =
      n.propertyId ?? (typeof n.ref?.propertyId === "string" ? n.ref.propertyId : null);
    const [p] = propertyId
      ? await rawRows<{ title: string }>(
          tx,
          sql`select title from property where id = ${propertyId}`,
        )
      : [];
    const [org] = FOR_CLEANERS.has(kind)
      ? await rawRows<{ name: string }>(
          tx,
          sql`select name from organization where id = ${event.orgId}`,
        )
      : [];
    const told = {
      people: await recipients(tx, deps.clock.now().toString(), kind, n.to ?? null, propertyId),
      // a mail of lists is worded on its own (spec 11 §11.2a)
      template: brief ? "morning_brief" : org ? "cleaner_notice" : "staff_notice",
      params: {
        ...(p ? { property: p.title } : {}),
        ...(org ? { host: org.name } : {}),
        ...n.params,
        kind,
        ...(n.text ? { text: n.text } : {}),
      },
    };
    // queued before any mail goes out: a mail service that is down does not silence the phones.
    // The address of a cleaner's page is for whoever has none yet
    if (kind !== "link")
      for (const person of told.people)
        await ringNotice(
          deps,
          tx,
          event.orgId,
          { kind: person.link ? "cleaner" : "user", id: person.id },
          {
            key: event.dedupeKey,
            propertyId,
            path: n.path ?? "/",
            mail: { template: told.template, params: told.params },
          },
        );
    return told;
  });
  if (people.length === 0) deps.log.warn({ kind, orgId: event.orgId }, "notice.nobody");
  let sent = 0;
  for (const person of people) {
    if (person.email === null) continue;
    const consumer = `notify.mail:${person.id}`;
    const done = await asSystem(deps.db, event.orgId, (tx) =>
      rawRows(
        tx,
        sql`select 1 from processed_event where consumer = ${consumer} and dedupe_key = ${event.dedupeKey}`,
      ),
    );
    if (done.length > 0) continue;
    // somebody without an account goes to their own page, not to one that asks for a password
    const path = person.link ? `/clean/${await deps.crypto.open(person.link)}` : n.path;
    await deps.mailer.send({
      to: person.email,
      template,
      locale: person.link ? cleanerLanguage(person.locale) : person.locale,
      params: {
        ...params,
        ...(path && deps.appUrl ? { url: `${deps.appUrl}${path}` } : {}),
      },
      key: `${event.dedupeKey}:${person.id}`,
    });
    await asSystem(deps.db, event.orgId, (tx) =>
      claimEvent(tx, event.orgId, consumer, event.dedupeKey),
    );
    sent++;
  }
  return sent;
}
