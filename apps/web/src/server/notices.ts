import type { Permission } from "@pms/authz";
import {
  deviceName,
  isTimeZone,
  linkLanguage,
  NOTICE_KINDS,
  NOTICE_WORDS,
  noticePath,
  noticeText,
  openThread,
  pushTarget,
  rightFor,
  topicOf,
  topicsFor,
  type Id,
  type NoticeKind,
  type NoticeSettings,
  type NoticeTopic,
  type QuietHours,
  type TopicWays,
} from "@pms/core";
import {
  asSystem,
  DrizzleNoticeRepository,
  DrizzlePushRepository,
  rawRows,
  sql,
  withoutTenant,
  type NoticeReader,
  type ReadableNotice,
} from "@pms/db";
import { headers } from "next/headers";
import type { NextRequest } from "next/server";
import { keyIn, through } from "@/lib/link";
import { container } from "./container";
import { badRequest, forbidden, notFound } from "./errors";
import { homeOf } from "./home";
import { currentLink } from "./link";
import { myRights, rightsIn } from "./my-rights";
import { currentOrgId, currentPerson } from "./session";
import { testHooksEnabled } from "./test-hooks";
import type { ActorCtx } from "./with-permission";

/**
 * What the bell, the list and the settings of one person need (spec 09 §9.11). Every question names
 * the person who asks: nobody reads what a colleague was told.
 */

/** The options of every handler here: one's own rows, and no line in the activity log for them. */
export const MINE = { scope: "organization", ownRows: true, audit: false } as const;

/** One line of the list, in the language of the page. */
export interface NoticeItem {
  id: string;
  topic: NoticeTopic;
  title: string;
  body: string;
  /** The page its next step is on. */
  path: string;
  at: string;
  isNew: boolean;
  read: boolean;
  urgent: boolean;
  /** Dealt with by now, by whoever. */
  done: boolean;
}

const PAGE = 20;

async function desk(ctx: ActorCtx) {
  const c = await container();
  const repo = new DrizzleNoticeRepository(ctx.tx, ctx.orgId, c.crypto);
  const nowMs = c.clock.now().epochMilliseconds;
  return {
    repo,
    push: new DrizzlePushRepository(ctx.tx, c.crypto),
    nowMs,
    nowIso: new Date(nowMs).toISOString(),
    /** What stands before every address for somebody who came by a link of their own (RBAC-13). */
    key: (await currentLink())?.key ?? null,
    reader: async (): Promise<NoticeReader> => {
      const [me] = await repo.people([ctx.userId]);
      if (!me) throw forbidden("notification:manage_own", "no grant here");
      return me;
    },
  };
}

/** The page its next step is on, for whoever reads it here. */
const pathOf = (n: ReadableNotice, reader: NoticeReader, key: string | null): string =>
  through(
    key,
    noticePath(n, n.propertyId, (right) => reader.can(right, null)),
  );

const line = (
  n: ReadableNotice,
  reader: NoticeReader,
  o: { locale: string; nowMs: number; key: string | null },
): NoticeItem => ({
  id: n.id,
  topic: topicOf(n.kind),
  ...noticeText(n, n.names, o.locale, o.nowMs),
  path: pathOf(n, reader, o.key),
  at: n.createdAt,
  isNew: n.seenAt === null && n.settledAt === null,
  read: n.readAt !== null,
  urgent: n.urgent,
  done: n.settledAt !== null,
});

export interface Look {
  /** The figure on the bell. */
  unseen: number;
  /** What nothing told them of yet: shown on the page they are on, and therefore nowhere else. */
  arrived: NoticeItem[];
}

/** From one page to the next something may come in that neither of them has asked for. */
const BETWEEN_PAGES_S = 60;

/**
 * An open page asks twice a minute. `active`: somebody is at it, so what comes in now appears
 * there and their phone stays quiet. `at` is the address of the page.
 */
export async function look(
  ctx: ActorCtx,
  i: { active: boolean; at: string; openFor: number },
): Promise<Look> {
  const { repo, reader, nowMs, nowIso, key } = await desk(ctx);
  const { locale } = ctx;
  if (i.active) {
    await repo.atWork(ctx.userId, locale);
    const thread = openThread(i.at);
    if (thread) await repo.seenThread(ctx.userId, thread, nowIso);
  }
  const since = new Date(nowMs - (i.openFor + BETWEEN_PAGES_S) * 1000).toISOString();
  const { unseen, untold } = await repo.waiting(ctx.userId, since);
  if (!i.active || untold === 0) return { unseen, arrived: [] };
  const me = await reader();
  const found = await repo.list(me, { limit: PAGE, untoldSince: since });
  await repo.shown(
    ctx.userId,
    found.map((n) => n.id),
    nowIso,
  );
  return { unseen, arrived: found.map((n) => line(n, me, { locale, nowMs, key })) };
}

export interface NoticePage {
  items: NoticeItem[];
  more: boolean;
}
export async function noticePage(ctx: ActorCtx, before?: string): Promise<NoticePage> {
  const { repo, reader, nowMs, key } = await desk(ctx);
  const { locale } = ctx;
  const me = await reader();
  const found = await repo.list(me, { limit: PAGE + 1, ...(before ? { before } : {}) });
  return {
    items: found.slice(0, PAGE).map((n) => line(n, me, { locale, nowMs, key })),
    more: found.length > PAGE,
  };
}

/** They looked at the list as far as `upTo`, or opened these; `read`: they are done with them. */
export async function markSeen(
  ctx: ActorCtx,
  i: { upTo?: string | undefined; ids?: string[] | undefined; read?: boolean | undefined },
): Promise<number> {
  const { repo, nowIso } = await desk(ctx);
  await repo.seen(ctx.userId, i.upTo ? { upTo: i.upTo } : (i.ids ?? []), nowIso, i.read ?? false);
  return (await repo.waiting(ctx.userId)).unseen;
}

export interface Bell {
  me: { user: string; session: string };
  /** The figure on it as the page is drawn. */
  unseen: number;
  /** They are told of the work given to them, and of nothing else. */
  own: boolean;
}
/** What somebody with a right for the office can be told of. */
const OFFICE_RIGHTS = [
  ...new Set((Object.keys(NOTICE_KINDS) as NoticeKind[]).map((kind) => rightFor(kind))),
].filter((right) => right !== null) as Permission[];

/**
 * For every page with a bell: whom it is for. Null when nobody is told anything here, and for the
 * office that looks at the page of somebody with a link: what is shown there is not told again.
 */
export async function bellOf(): Promise<Bell | null> {
  const [person, orgId, rights] = await Promise.all([currentPerson(), currentOrgId(), myRights()]);
  if (!person || !orgId || !rights.mayOwn("notification:manage_own")) return null;
  if (person.link?.visited) return null;
  const c = await container();
  const { unseen } = await asSystem(c.db.db, orgId, (tx) =>
    new DrizzleNoticeRepository(tx, orgId, c.crypto).waiting(person.userId),
  );
  // the page only has to tell one sign-in from the next, and one link from the one before
  const wayIn = person.link?.key ?? person.sessionId ?? "";
  return {
    me: { user: person.userId, session: c.sha256Hex(wayIn).slice(0, 16) },
    unseen,
    own: !OFFICE_RIGHTS.some((right) => rights.may(right)),
  };
}

// ---- the devices -------------------------------------------------------------------------------

export interface NoticeDevice {
  id: string;
  /** "Chrome · Windows", as the browser says it. */
  name: string;
  /** This browser, by the sign-in it has. Behind a link the browser alone knows which one it is. */
  here: boolean;
  lastUsedAt: string | null;
}
export interface NoticeDevices {
  /** What a browser needs to know before it can be asked to show anything. */
  key: string;
  devices: NoticeDevice[];
}

export async function noticeDevices(ctx: ActorCtx): Promise<NoticeDevices> {
  const { push } = await desk(ctx);
  const c = await container();
  const session = (await currentPerson())?.sessionId;
  const key = await push.key(() => c.push.newKey());
  const devices = await push.of(ctx.userId);
  return {
    key: key.publicKey,
    devices: devices.map((d) => ({
      id: d.id,
      name: d.name,
      here: d.sessionId !== null && d.sessionId === session,
      lastUsedAt: d.lastUsedAt,
    })),
  };
}

/**
 * This browser shows their notices from now on, and nobody else's. A `renew` comes from a browser
 * that believes it is on: one they switched off from another device stays off, and is told so.
 */
export async function addDevice(
  ctx: ActorCtx,
  i: {
    subscription: unknown;
    zone?: string | undefined;
    renew?: boolean | undefined;
    was?: string | undefined;
  },
  own: string,
): Promise<{ id: string }> {
  const person = await currentPerson();
  if (!person || person.link?.visited)
    throw forbidden("notification:manage_own", "a device belongs to the browser of its person");
  const { sessionId } = person;
  const target = pushTarget(i.subscription, testHooksEnabled() ? own : undefined);
  if (!target) throw badRequest("That is not an address notifications can be sent to");
  const { push, repo, reader } = await desk(ctx);
  const was = i.was ?? target.endpoint;
  if (i.renew && !(await push.knows({ userId: ctx.userId, sessionId, endpoint: was })))
    throw notFound();
  const id = await push.add({
    ...{ userId: ctx.userId, sessionId, target, was },
    name: deviceName((await headers()).get("user-agent") ?? ""),
  });
  const { settings } = await reader();
  if (isTimeZone(i.zone) && i.zone !== settings.zone)
    await repo.saveSettings(ctx.userId, { ...settings, zone: i.zone });
  return { id };
}

export async function removeDevice(ctx: ActorCtx, id: string): Promise<void> {
  await (await desk(ctx)).push.remove(ctx.userId, id);
}

/** What the test needs to reach one of their devices; null when it is not there any more. */
export async function deviceToTest(ctx: ActorCtx, id: string) {
  const { push, repo, key } = await desk(ctx);
  const c = await container();
  const target = (await push.targets([ctx.userId])).find((d) => d.id === id);
  if (!target) return null;
  return {
    target,
    key: await push.key(() => c.push.newKey()),
    count: (await repo.waiting(ctx.userId)).unseen,
    locale: ctx.locale,
    path: through(key, "/n/settings"),
  };
}

// ---- what they want ------------------------------------------------------------------------------

export interface TopicChoice extends TopicWays {
  topic: NoticeTopic;
  name: string;
}
export interface NoticeChoices extends NoticeDevices {
  topics: TopicChoice[];
  /** Also of what a place answers by itself in time; null where none of theirs does. */
  everyMessage: boolean | null;
  /** No guest's name and nobody's words on their screens. */
  discreet: boolean;
  quiet: QuietHours;
  /** The clock their quiet hours are on. */
  zone: string;
  /** Null when nobody knows an address of theirs: then nothing goes by email. */
  email: string | null;
}

/** Only what somebody could be told of is offered: who cannot see payouts is not asked about them. */
export async function noticeChoices(ctx: ActorCtx): Promise<NoticeChoices> {
  const { reader } = await desk(ctx);
  const me = await reader();
  const places = await rawRows<{ id: string; alone: boolean }>(
    ctx.tx,
    sql`select id, coalesce((settings -> 'auto_answer' ->> 'on')::boolean, false) as alone from property where archived_at is null`,
  );
  const words = NOTICE_WORDS[linkLanguage(ctx.locale)].topics;
  const { settings } = me;
  const alone = places.some((p) => p.alone && me.can(rightFor("message_new")!, p.id));
  return {
    ...(await noticeDevices(ctx)),
    topics: topicsFor(
      me,
      places.map((p) => p.id),
    ).map((topic) => ({ topic, name: words[topic], ...settings.topics[topic] })),
    everyMessage: alone || settings.everyMessage ? settings.everyMessage : null,
    discreet: settings.discreet,
    quiet: settings.quiet,
    zone: settings.zone ?? me.zone,
    email: me.email,
  };
}

/** What they changed; what they were not asked about stays as it is. */
export async function saveChoices(
  ctx: ActorCtx,
  i: {
    topics: Partial<NoticeSettings["topics"]>;
    everyMessage?: boolean | undefined;
    discreet?: boolean | undefined;
    quiet: QuietHours;
    zone?: string | undefined;
  },
): Promise<void> {
  const { repo, reader } = await desk(ctx);
  const { settings } = await reader();
  await repo.saveSettings(ctx.userId, {
    topics: { ...settings.topics, ...i.topics },
    everyMessage: i.everyMessage ?? settings.everyMessage,
    discreet: i.discreet ?? settings.discreet,
    quiet: i.quiet,
    zone: isTimeZone(i.zone) ? i.zone : settings.zone,
  });
}

// ---- the short addresses in mails and on phones --------------------------------------------------

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Whose notice an address names, asked before the organization is known: a mail read at home may be
 * about another organization than the one this browser is in. Only their own is ever found.
 */
export async function noticeAt(id: string): Promise<{ id: string; org: string | null }> {
  const person = await currentPerson();
  if (!person || !UUID.test(id)) return { id, org: null };
  const c = await container();
  const [n] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ org: string }>(
      tx,
      sql`select org_id as org from notification where id = ${id} and user_id = ${person.userId}`,
    ),
  );
  return { id, org: n?.org ?? null };
}

/** Opened from outside: read, and the page it leads to. Null when it is not there any more. */
export async function openNotice(ctx: ActorCtx, id: string): Promise<string | null> {
  const { repo, reader, nowIso, key } = await desk(ctx);
  const me = await reader();
  const n = await repo.open(me, id, nowIso);
  return n && pathOf(n, me, key);
}

export interface ListAt {
  org: string | null;
  /** The page with their list on it, opened. */
  list: string;
  settings: string;
}
/** Where one's list and one's settings are, in the organization an address names. */
export async function listAt(org: string | null): Promise<ListAt> {
  const picked = org && UUID.test(org) ? org : null;
  const key = (await currentLink())?.key ?? null;
  const home = homeOf(await rightsIn((picked as Id | null) ?? (await currentOrgId())));
  return {
    org: picked,
    list: through(key, `${home}?notices=1`),
    settings: through(key, home === "/cleaner" ? "/cleaner/settings" : "/settings/notifications"),
  };
}

/** Where an address leads that is not for whoever opened it: to their own page, whatever it is. */
export const ownPage = (req: NextRequest): string => through(keyIn(req.nextUrl.pathname), "/");
