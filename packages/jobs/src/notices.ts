import {
  ALONE_WITHIN_MS,
  follow,
  groupPushes,
  inPublic,
  linkLanguage,
  MAIL_APART_MS,
  mailsAlone,
  manyText,
  moreText,
  newsIn,
  NOTICE_KINDS,
  noticeMark,
  noticeText,
  personalPage,
  pushPayload,
  tellings,
  topicOf,
  whenToTell,
  type Clock,
  type Crypto,
  type Mailer,
  type News,
  type NoticeKind,
  type NoticePush,
  type NoticeSettings,
  type PushKey,
  type PushMessage,
  type PushSender,
  withoutEnding,
} from "@pms/core";
import {
  asSystem,
  DrizzleNoticeRepository,
  DrizzlePushRepository,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type DeviceTarget,
  type NewNotice,
  type NoticeReader,
  type ReadableNotice,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { organizationVoice } from "./account-mail.js";

/**
 * Notices (spec 09 §9.11). A look reads what was written since the last one and writes down who
 * has to hear of it; what is due then goes to phones and mailboxes. A look that comes twice, or
 * late, tells the same things once: the rows decide, not the event that asked for the look.
 */
export interface NoticeDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
  push: PushSender;
  appUrl: string;
}

/** Every look reads this much back: what a slow transaction wrote shows up late. */
const LOOKS_BACK_MS = 2 * 60_000;
/** A phone that is off gets what came in within this time. */
const PUSH_KEEPS_SECONDS = 12 * 3600;
/** One mail lists this many; its button leads to the rest. */
const MAIL_LISTS = 20;
/** Messages on their way to the push services at the same time. */
const AT_ONCE = 8;

const iso = (ms: number): string => new Date(ms).toISOString();
/** The reader's list. Somebody with two organizations lands in the right one. */
const listPath = (orgId: string): string => `/n?org=${orgId}`;
/** What stands before every address for somebody whose way in is a link of their own (RBAC-13). */
const doorOf = async (
  crypto: Pick<Crypto, "open">,
  person: Pick<NoticeReader, "linkSealed">,
): Promise<string> =>
  person.linkSealed === null ? "" : personalPage(await crypto.open(person.linkSealed));

/** Look once: what is new, for whom, and what has settled by itself. Returns how many were told. */
export async function lookForNews(
  deps: Pick<NoticeDeps, "db" | "clock" | "crypto">,
  orgId: string,
): Promise<number> {
  const nowMs = deps.clock.now().epochMilliseconds;
  return asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleNoticeRepository(tx, orgId, deps.crypto);
    const { since, recent } = await repo.watch(iso(nowMs));
    const written = await repo.written(
      since,
      iso(nowMs),
      recent.map((r) => r.id),
    );
    const { news, told } = newsIn(written, Date.parse(since), nowMs);
    const added = news.length > 0 ? await tell(repo, news, nowMs) : 0;
    await repo.told(told);
    await repo.settle(iso(nowMs));
    await repo.watched(
      iso(nowMs),
      // what the next look will read again
      [...recent, ...written.bookings.map((b) => ({ id: b.revisionId, at: b.atMs }))].filter(
        (r) => r.at > nowMs - LOOKS_BACK_MS - 1_000,
      ),
    );
    return added;
  });
}

async function tell(
  repo: DrizzleNoticeRepository,
  news: readonly News[],
  nowMs: number,
): Promise<number> {
  const all = tellings(news, await repo.people()).flatMap(({ person, news: own }) =>
    own.map((n) => ({ person, n })),
  );
  const known = await repo.already(all.map(({ person, n }) => ({ userId: person.id, key: n.key })));
  const fresh = all.filter(({ person, n }) => !known.has(`${person.id} ${n.key}`));
  const unseen = await repo.unseenAbout(
    [...new Set(fresh.map((x) => x.person.id))],
    [...new Set(fresh.map((x) => x.n.subjectId))],
  );
  const replaced = new Set<string>();
  const add: NewNotice[] = [];
  for (const { person, n } of fresh) {
    const theirs = unseen.filter((u) => u.userId === person.id && !replaced.has(u.id));
    const { tell: now, instead } = follow(n, theirs);
    for (const id of instead) replaced.add(id);
    if (!now) continue;
    const { pushAt, mailAt } = whenToTell(
      {
        kind: now.kind,
        urgent: now.urgent,
        atMs: nowMs,
        ...(now.kind === "message_new" && now.facts.at
          ? { wroteMs: Date.parse(now.facts.at) }
          : {}),
      },
      person.settings,
      {
        devices: person.devices > 0,
        mail: person.email !== null,
        active: person.active,
        zone: person.zone,
      },
    );
    // the second message does not make the first one wait longer
    const before = theirs.filter((u) => instead.includes(u.id));
    const sooner = (at: number | null, was: ReadonlyArray<string | null>): string | null => {
      if (at === null) return null;
      const planned = was.flatMap((x) => (x === null ? [] : [Date.parse(x)]));
      return iso(Math.min(at, ...planned));
    };
    const ways = person.settings.topics[topicOf(now.kind)];
    // what stands on their phone or in their mailbox still opens the right thing
    const same = before.find((u) => u.reached) ?? before[0];
    add.push({
      ...(same ? { id: same.id } : {}),
      kind: now.kind,
      facts: now.facts,
      subjectId: now.subjectId,
      userId: person.id,
      propertyId: now.propertyId,
      urgent: now.urgent,
      key: now.key,
      pushAt: sooner(
        pushAt,
        before.map((u) => u.pushAt),
      ),
      mailAt: sooner(
        mailAt,
        before.map((u) => u.mailAt),
      ),
      quiet: !ways.push && !ways.mail,
    });
  }
  await repo.drop([...replaced]);
  await repo.add(add, iso(nowMs));
  return add.length;
}

/** The people these notices are for, each with their own; what belongs to nobody any more goes. */
async function readers(
  repo: DrizzleNoticeRepository,
  due: ReadonlyMap<string, readonly string[]>,
): Promise<Array<{ person: NoticeReader; notices: ReadableNotice[] }>> {
  const people = await repo.people([...due.keys()]);
  const gone = [...due].filter(([userId]) => !people.some((p) => p.id === userId));
  await repo.drop(gone.flatMap(([, ids]) => ids));
  const out: Array<{ person: NoticeReader; notices: ReadableNotice[] }> = [];
  for (const person of people)
    out.push({ person, notices: await repo.byIds(person, due.get(person.id) ?? []) });
  return out;
}

const each = async <T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> => {
  const waiting = [...items];
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, waiting.length) }, async () => {
      for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await run(item);
    }),
  );
};

/** What one phone shows for what is due: each notice, or one line for many. */
export function pushesFor(
  person: Pick<NoticeReader, "locale"> & { settings: Pick<NoticeSettings, "discreet"> },
  notices: readonly ReadableNotice[],
  o: {
    orgId: string;
    appUrl: string;
    /** Before every path, for somebody who comes by link. */
    door?: string;
    count: number;
    nowMs: number;
    sha256Hex: (s: string) => string;
  },
): PushMessage[] {
  const door = o.door ?? "";
  // the oldest first, so the latest ends up on top
  const { each: single, together } = groupPushes(
    [...notices].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
  const message = (p: Omit<NoticePush, "count" | "lang">): PushMessage => ({
    payload: JSON.stringify(
      pushPayload(
        {
          ...p,
          title: [...p.title].slice(0, 160).join(""),
          body: [...p.body].slice(0, 320).join(""),
          count: o.count,
          lang: linkLanguage(person.locale),
        },
        o.appUrl,
      ),
    ),
    urgent: p.urgent,
    ttlSeconds: PUSH_KEEPS_SECONDS,
    topic: o.sha256Hex(p.tag).slice(0, 32),
  });
  return [
    ...(together.length > 0
      ? [
          message({
            ...manyText(
              together.map((n) => topicOf(n.kind)),
              person.locale,
            ),
            path: `${door}${listPath(o.orgId)}`,
            tag: "many",
            urgent: false,
            at: together.at(-1)!.createdAt,
          }),
        ]
      : []),
    ...single.map((n) =>
      message({
        ...noticeText(
          n,
          person.settings.discreet ? inPublic(n.names) : n.names,
          person.locale,
          o.nowMs,
        ),
        path: `${door}/n/${n.id}`,
        tag: noticeMark(n),
        urgent: n.urgent,
        at: n.createdAt,
      }),
    ),
  ];
}

interface PushRound {
  key: PushKey;
  people: Array<{ ids: string[]; messages: PushMessage[]; devices: DeviceTarget[] }>;
}

/** Phones and computers. Sent outside any transaction; an address its browser gave up is forgotten. */
export async function sendPushes(
  deps: Pick<NoticeDeps, "db" | "clock" | "crypto" | "push" | "appUrl">,
  orgId: string,
): Promise<number> {
  const nowMs = deps.clock.now().epochMilliseconds;
  const round = await asSystem(deps.db, orgId, async (tx): Promise<PushRound | null> => {
    const repo = new DrizzleNoticeRepository(tx, orgId, deps.crypto);
    const due = new Map<string, string[]>();
    for (const n of await repo.duePushes(iso(nowMs)))
      due.set(n.userId, [...(due.get(n.userId) ?? []), n.id]);
    if (due.size === 0) return null;
    const push = new DrizzlePushRepository(tx, deps.crypto);
    const devices = await push.targets([...due.keys()]);
    const key = await push.key(() => deps.push.newKey());
    const people: PushRound["people"] = [];
    for (const { person, notices } of await readers(repo, due)) {
      const mine = devices.filter((d) => d.userId === person.id);
      const ids = notices.map((n) => n.id);
      if (mine.length === 0) {
        // signed out of the last one since: the mail has to do
        await repo.pushed(ids, null);
        continue;
      }
      people.push({
        ids,
        devices: mine,
        messages: pushesFor(person, notices, {
          orgId,
          appUrl: deps.appUrl,
          door: await doorOf(deps.crypto, person),
          count: (await repo.waiting(person.id)).unseen,
          nowMs,
          sha256Hex: (s) => deps.crypto.sha256Hex(s),
        }),
      });
    }
    return { key, people };
  });
  if (!round || round.people.length === 0) return 0;

  const sent = new Set<string>();
  const gone = new Set<string>();
  const refused = new Set<string>();
  const later = new Set<string>();
  await each(
    round.people.flatMap((p) => p.devices.map((d) => ({ d, messages: p.messages }))),
    async ({ d, messages }) => {
      // one after the other, so they show in the order things happened
      for (const m of messages) {
        const outcome = await deps.push.send(d, m, round.key);
        if (outcome === "sent") sent.add(d.id);
        else {
          (outcome === "gone" ? gone : outcome === "refused" ? refused : later).add(d.id);
          break;
        }
      }
    },
  );
  const reached = round.people.filter((p) => p.devices.some((d) => sent.has(d.id)));
  // nobody there who could still take it: no use in trying again
  const lost = round.people.filter(
    (p) => !reached.includes(p) && p.devices.every((d) => !later.has(d.id)),
  );
  await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleNoticeRepository(tx, orgId, deps.crypto);
    await repo.pushed(
      reached.flatMap((p) => p.ids),
      iso(nowMs),
    );
    await repo.pushed(
      lost.flatMap((p) => p.ids),
      null,
    );
    await new DrizzlePushRepository(tx, deps.crypto).answered({
      sent: [...sent],
      gone: [...gone],
      refused: [...refused],
    });
  });
  return reached.length;
}

/** One mail for everything a person has not looked at. */
export async function sendNoticeMails(
  deps: Pick<NoticeDeps, "db" | "clock" | "crypto" | "log" | "mailer" | "appUrl">,
  orgId: string,
): Promise<number> {
  const nowMs = deps.clock.now().epochMilliseconds;
  const page = (path: string): string => `${withoutEnding(deps.appUrl, "/")}${path}`;
  const mails = await asSystem(deps.db, orgId, async (tx) => {
    const repo = new DrizzleNoticeRepository(tx, orgId, deps.crypto);
    const due = await repo.dueMails(iso(nowMs), {
      apartMs: MAIL_APART_MS,
      alone: (Object.keys(NOTICE_KINDS) as NoticeKind[]).filter(mailsAlone),
    });
    if (due.length === 0) return [];
    const { brand } = await organizationVoice(tx, orgId);
    const letters = await readers(repo, new Map(due.map((d) => [d.userId, d.ids])));
    const doors = new Map<string, string>();
    for (const { person } of letters) doors.set(person.id, await doorOf(deps.crypto, person));
    return letters.flatMap(({ person, notices }) => {
      if (person.email === null) return [];
      const door = doors.get(person.id) ?? "";
      // what cannot wait first, then the latest
      const items = [...notices]
        .sort((a, b) => Number(b.urgent) - Number(a.urgent))
        .map((n) => ({
          ...noticeText(n, n.names, person.locale, nowMs),
          url: page(`${door}/n/${n.id}`),
        }));
      return {
        ids: notices.map((n) => n.id),
        mail: {
          to: person.email,
          template: "notices",
          locale: person.locale,
          params: {
            org: brand,
            subject: moreText(items[0]?.title ?? "", items.length - 1, person.locale),
            items: JSON.stringify(
              items.slice(0, MAIL_LISTS).map((i) => ({ title: i.title, text: i.body, url: i.url })),
            ),
            url: page(`${door}${listPath(orgId)}`),
            choose: page(`${door}/n/settings?org=${orgId}`),
          },
        },
      };
    });
  });
  const away: string[][] = [];
  await each(
    mails.filter((m) => m.ids.length > 0),
    async (m) => {
      try {
        await deps.mailer.send(m.mail);
        away.push(m.ids);
      } catch (e) {
        // tried again in two minutes, five times in all; the list in the app has it either way
        deps.log.warn(
          { orgId, err: e instanceof Error ? e.message : String(e) },
          "notice.mail.failed",
        );
      }
    },
  );
  if (away.length > 0)
    await asSystem(deps.db, orgId, (tx) =>
      new DrizzleNoticeRepository(tx, orgId, deps.crypto).mailed(away.flat(), iso(nowMs)),
    );
  return away.length;
}

/**
 * One organization: look, then send what is due. `nextMs` says when the next notice is due to go
 * out, so whoever runs this can come back then.
 */
export async function tellPeople(
  deps: NoticeDeps,
  orgId: string,
): Promise<{ told: number; pushed: number; mailed: number; nextMs: number | null }> {
  const told = await lookForNews(deps, orgId);
  const pushed = await sendPushes(deps, orgId);
  const mailed = await sendNoticeMails(deps, orgId);
  const next = await asSystem(deps.db, orgId, (tx) =>
    new DrizzleNoticeRepository(tx, orgId, deps.crypto).nextDue(),
  );
  return { told, pushed, mailed, nextMs: next === null ? null : Date.parse(next) };
}

/** So many minutes until every organization was looked at once more, whether it asked or not. */
const ROUND_MINUTES = 15;

/**
 * Who needs a look this minute although nothing was written: an answer that is late now, a message
 * a place should have answered by itself or looked at by now, a request that ends soon, a notice
 * whose time has come. And a part of everybody, so that a look nobody asked for is at most a
 * quarter of an hour late.
 */
export async function orgsToTell(db: Db, nowIso: string): Promise<string[]> {
  const minute = Math.floor(Date.parse(nowIso) / 60_000) % ROUND_MINUTES;
  /** What should have happened by itself some minutes ago; twice, in case one tick is late. */
  const overdue = sql`between ${nowIso}::timestamptz - make_interval(secs => ${(2 * ALONE_WITHIN_MS) / 1000}) and ${nowIso}::timestamptz - make_interval(secs => ${ALONE_WITHIN_MS / 1000})`;
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select org_id as id from notification where push_at <= ${nowIso}
        union select org_id from notification where mail_at <= ${nowIso}
        union select org_id from message_thread where first_response_due_at > ${nowIso}::timestamptz - interval '3 minutes' and first_response_due_at <= ${nowIso}
        union select org_id from auto_answer where state = 'waiting' and due_at ${overdue}
        union select t.org_id from property p join message_thread t on t.org_id = p.org_id and t.property_id = p.id and t.state = 'open' and t.last_inbound_at ${overdue}
          where p.archived_at is null and (p.settings -> 'auto_answer' ->> 'on')::boolean
        union select org_id from booking_request where state = 'open' and respond_by > ${nowIso}::timestamptz + interval '177 minutes' and respond_by <= ${nowIso}::timestamptz + interval '3 hours'
        union select id from organization where mod(abs(hashtext(id::text)::bigint), ${ROUND_MINUTES}) = ${minute}`,
    ),
  );
  return rows.map((r) => r.id);
}

/** Old news, and news of people who left, is nobody's any more. */
export async function forgetOldNotices(
  deps: Pick<NoticeDeps, "db" | "log">,
  days = 60,
): Promise<number> {
  const rows = await withoutTenant(deps.db, (tx) =>
    rawRows<{ n: number }>(
      tx,
      sql`with old as (delete from notification where created_at < now() - make_interval(days => ${days}) returning 1) select count(*)::int as n from old`,
    ),
  );
  const forgotten = rows[0]?.n ?? 0;
  if (forgotten > 0) deps.log.info({ forgotten }, "retention.notices");
  return forgotten;
}
