import { getTranslations } from "next-intl/server";
import type { SystemRole } from "@pms/authz";
import {
  askChat,
  callingCode,
  dayChat,
  dayRoute,
  linkChat,
  linkLanguage,
  personalPage,
  phoneText,
  qrPath,
  stillToDo,
  withoutEnding,
  type DomainError,
  type Id,
  type LinkLanguage,
  type LinkWork,
} from "@pms/core";
import {
  cleaningJob,
  DrizzleIdentityRepository,
  DrizzleOperationsRepository,
  DrizzleTeamRepository,
  rawRows,
  sql,
  todayThere,
  uuids,
  type FollowedRegular,
  type LeftWork,
  type MemberRow,
  type PersonsLink,
  type TaskRow,
} from "@pms/db";
import { placeName } from "@/lib/place";
import { identity } from "./auth-flows";
import { container } from "./container";
import { cleansAt, crewMember } from "./crews";
import { Refusal } from "./errors";
import { givingOf, rightsOf } from "./rights";
import { changeRole, removeMember } from "./team";
import type { ActorCtx } from "./with-permission";

/**
 * People who clean or repair with a link of their own (spec 08 §8.7a, spec 02 RBAC-13), as the
 * office sees them. Personas: the operations coordinator and the owner-operator.
 */
export const LINK_ROLES = ["cleaner", "maintenance_tech"] as const;
export type LinkRole = (typeof LINK_ROLES)[number];
export const WORK: Record<LinkRole, LinkWork> = { cleaner: "cleans", maintenance_tech: "repairs" };

export interface LinkPerson {
  id: string;
  name: string;
  roleKey: LinkRole;
  language: LinkLanguage;
  /** As people read it: "+351 912 345 678". */
  phone: string | null;
  email: string | null;
  /** When they last opened their page; null until they do. */
  seenAt: string | null;
  /** Cleans to come or open repairs, and how many of them they have not answered. */
  ahead: number;
  unanswered: number;
}

export interface LinksView {
  people: LinkPerson[];
  /** What whoever looks may add somebody for; none when that is not theirs to do. */
  roles: LinkRole[];
  /** What a new one starts with: the code of the country, and the language spoken there. */
  start: { phone: string; language: LinkLanguage };
}

type OnALink = MemberRow & { link: PersonsLink; roleKey: LinkRole };
const onALink = (m: MemberRow): m is OnALink =>
  m.link !== null && (LINK_ROLES as readonly (string | null)[]).includes(m.roleKey);

/** Portugal speaks Portuguese: a good first guess, changed with one press. */
function spokenIn(country: string): LinkLanguage {
  try {
    return linkLanguage(new Intl.Locale(`und-${country}`).maximize().language);
  } catch {
    return "en";
  }
}

export async function linksView(ctx: ActorCtx): Promise<LinksView> {
  const may = await rightsOf(ctx);
  const giving = await givingOf(ctx);
  const roles = LINK_ROLES.filter((r) => may("turnover:assign") && giving(r));
  const [org] = await rawRows<{ country: string }>(
    ctx.tx,
    sql`select country from organization where id = ${ctx.orgId}`,
  );
  const country = org?.country ?? "";
  const code = callingCode(country);
  const members = await new DrizzleTeamRepository(ctx.tx, ctx.orgId).members();
  const theirs = members.filter(onALink).filter((m) => roles.includes(m.roleKey));
  const work = await workOf(
    ctx,
    theirs.map((m) => m.userId),
  );
  return {
    people: theirs.map((m) => ({
      ...{ id: m.userId, name: m.name, roleKey: m.roleKey },
      language: linkLanguage(m.link.language),
      phone: m.link.phone && phoneText(m.link.phone),
      ...{ email: m.link.email, seenAt: m.link.seenAt },
      ...(work.get(m.userId)?.[WORK[m.roleKey]] ?? { ahead: 0, unanswered: 0 }),
    })),
    roles,
    start: { phone: code ? `+${code} ` : "", language: spokenIn(country) },
  };
}

/** Everybody whose link whoever looks may send. */
export async function reachedByLink(ctx: ActorCtx): Promise<string[]> {
  const giving = await givingOf(ctx);
  const members = await new DrizzleTeamRepository(ctx.tx, ctx.orgId).members();
  return members.flatMap((m) => (onALink(m) && giving(m.roleKey) ? [m.userId] : []));
}

type Ahead = Pick<LinkPerson, "ahead" | "unanswered">;
async function workOf(
  ctx: ActorCtx,
  people: readonly string[],
): Promise<Map<string, Partial<Record<LinkWork, Ahead>>>> {
  if (people.length === 0) return new Map();
  const nowIso = (await container()).clock.now().toString();
  const rows = await rawRows<Ahead & { id: string; work: LinkWork }>(
    ctx.tx,
    sql`select t.assignee_id as id, 'cleans' as work, count(*)::int as ahead,
          (count(*) filter (where t.state = 'assigned'))::int as unanswered
        from turnover_task t join property p on p.id = t.property_id
        where t.org_id = ${ctx.orgId} and t.assignee_id = any(${uuids(people)})
          and t.state in ('assigned', 'accepted', 'on_site') and t.date >= ${todayThere(nowIso)}
        group by t.assignee_id
        union all
        select m.assignee_id, 'repairs', count(*)::int, (count(*) filter (where m.state = 'assigned'))::int
        from maintenance_issue m
        where m.org_id = ${ctx.orgId} and m.assignee_id = any(${uuids(people)}) and m.state <> 'closed'
        group by m.assignee_id`,
  );
  const found = new Map<string, Partial<Record<LinkWork, Ahead>>>();
  for (const { id, work, ...n } of rows) found.set(id, { ...found.get(id), [work]: n });
  return found;
}

const no = async (
  status: number,
  code: string,
  key: "gone" | "mayNot" | "noAddress" | "failed" | "answered" | "noneThatDay",
): Promise<Refusal> => new Refusal(status, code, (await getTranslations("byLink.errors"))(key));
const refused = (e: DomainError): Promise<Refusal> =>
  no(409, e.code, e.code === "identity.no_address" ? "noAddress" : "failed");

/** Nobody gives or takes what can do more than their own role (RBAC-11), a link included. */
async function mustGive(ctx: ActorCtx, role: SystemRole): Promise<void> {
  if (!(await givingOf(ctx))(role)) throw await no(403, "role_beyond_own", "mayNot");
}

/** Somebody with a link, for whoever may act for them. */
async function person(ctx: ActorCtx, userId: string): Promise<OnALink> {
  const all = await new DrizzleTeamRepository(ctx.tx, ctx.orgId).members();
  const found = all.filter(onALink).find((m) => m.userId === userId);
  if (!found) throw await no(404, "not_found", "gone");
  await mustGive(ctx, found.roleKey);
  return found;
}

/** Everything the office needs to hand a link on: it goes out from their own telephone, or by mail. */
export interface LinkToSend {
  id: string;
  name: string;
  roleKey: LinkRole;
  url: string;
  /** The message for a chat, in the language of whoever reads it. */
  words: string;
  /** Digits, as the address of a chat takes them. */
  phone: string | null;
  email: string | null;
  /** The same address for a camera, for somebody who stands beside you. */
  code: { size: number; path: string };
}

/** The whole address of the page behind a link, for whatever opens it outside of this browser. */
export const pageBehind = async (key: string): Promise<string> =>
  withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/") + personalPage(key);

const letterOf = async (ctx: ActorCtx, m: OnALink, key: string) => {
  const [org] = await rawRows<{ name: string }>(
    ctx.tx,
    sql`select name from organization where id = ${ctx.orgId}`,
  );
  return {
    ...{ name: m.name, locale: linkLanguage(m.link.language), orgName: org?.name ?? "" },
    ...{ work: WORK[m.roleKey], url: await pageBehind(key) },
  };
};

/** Something to say about a day, which the link then opens. */
interface AboutDay {
  date: string;
  words: (language: LinkLanguage, who: { name: string; url: string }) => string;
}

/** The link as it goes out: by itself, or with words about a day of theirs. */
async function toSend(
  ctx: ActorCtx,
  userId: string,
  key: string,
  about?: AboutDay,
): Promise<LinkToSend> {
  const m = await person(ctx, userId);
  const { name, orgName: org, url: page, locale, work } = await letterOf(ctx, m, key);
  const url = about ? `${page}?date=${about.date}` : page;
  const words = about
    ? about.words(locale, { name, url })
    : linkChat(locale, work, { name, org, url });
  return {
    ...{ id: m.userId, name, roleKey: m.roleKey, url, words, phone: m.link.phone },
    // the letter only brings the link; of their cleans they hear by mail anyway
    ...{ email: about ? null : m.link.email, code: qrPath(url) },
  };
}

const kept = async (ctx: ActorCtx, userId: string) => {
  const link = await new DrizzleIdentityRepository(ctx.tx).findPersonalLink(userId as Id);
  if (!link) throw await no(404, "not_found", "gone");
  return link;
};

export interface PersonInput {
  name: string;
  roleKey: LinkRole;
  language: LinkLanguage;
  /** Digits with the code of the country. */
  phone: string | null;
  email: string | null;
  /** Where they clean regularly (CLN-2); left out: as it is. */
  at?: "all" | string[] | undefined;
}

/** The same number twice is the same person twice: half their cleans would be on another page. */
async function onlyOnce(ctx: ActorCtx, phone: string | null, but?: string): Promise<void> {
  if (phone === null) return;
  const all = await new DrizzleTeamRepository(ctx.tx, ctx.orgId).members();
  const same = all.find((m) => m.link?.phone === phone && m.userId !== but);
  if (!same) return;
  const t = await getTranslations("byLink.errors");
  throw new Refusal(409, "same_phone", t("samePhone", { name: same.name }));
}

export async function addPerson(
  ctx: ActorCtx,
  { crewId, at, language, ...p }: PersonInput & { crewId: string | null },
): Promise<{ link: LinkToSend; theirs: number }> {
  await mustGive(ctx, p.roleKey);
  await onlyOnce(ctx, p.phone);
  const r = await (
    await identity(ctx.tx)
  ).addByLink({ ...p, orgId: ctx.orgId, locale: language, addedBy: ctx.userId });
  if (!r.ok) throw await refused(r.error);
  const userId = r.value.user.id;
  if (crewId !== null && p.roleKey === "cleaner")
    await crewMember(ctx, { crewId, userId, in: true });
  const followed = at?.length && p.roleKey === "cleaner" ? await cleansAt(ctx, userId, at) : null;
  return { link: await toSend(ctx, userId, r.value.token), theirs: followed?.moved ?? 0 };
}

/** Their link as it is, to be sent once more. */
export async function theirLink(ctx: ActorCtx, userId: string): Promise<LinkToSend> {
  const link = await kept(ctx, userId);
  return toSend(ctx, userId, await (await identity(ctx.tx)).keyOf(link));
}

const inWords = (t: TaskRow) => ({
  place: placeName(t.propertyTitle, t.unitName),
  clean: { date: t.date, from: t.windowFrom, to: t.windowTo },
});

/** "Can you clean …?", for a chat with whoever has a clean and has not answered yet (OPS-20). */
export async function askAbout(
  ctx: ActorCtx,
  { taskId, userId }: { taskId: string; userId: string },
): Promise<LinkToSend> {
  const clean = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).task(taskId);
  if (clean?.assigneeId !== userId || clean.state !== "assigned")
    throw await no(409, "answered", "answered");
  const link = await kept(ctx, userId);
  return toSend(ctx, userId, await (await identity(ctx.tx)).keyOf(link), {
    date: clean.date,
    words: (language, who) => askChat(language, { ...who, ...inWords(clean) }),
  });
}

/** Everything somebody has on a day, in its order, for a chat: not every phone shows notices (CLN-3). */
export async function dayToSend(
  ctx: ActorCtx,
  { userId, date }: { userId: string; date: string },
): Promise<LinkToSend> {
  const tasks = (
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).tasksOn(date, { assigneeId: userId })
  ).filter(stillToDo);
  if (tasks.length === 0) throw await no(409, "none_that_day", "noneThatDay");
  const cleans = dayRoute(tasks.map(cleaningJob)).map((stop) => {
    const t = tasks.find((x) => x.id === stop.jobId)!;
    return { ...inWords(t), sameDay: t.isSameDay, open: t.state === "assigned" };
  });
  const link = await kept(ctx, userId);
  return toSend(ctx, userId, await (await identity(ctx.tx)).keyOf(link), {
    date,
    words: (language, who) => dayChat(language, { ...who, date, cleans }),
  });
}

/** For a telephone that is lost: another link, and the one before opens nothing from now on. */
export async function anotherLink(ctx: ActorCtx, userId: string): Promise<LinkToSend> {
  await person(ctx, userId);
  const { token } = await (await identity(ctx.tx)).renewLink({ userId: userId as Id });
  return toSend(ctx, userId, token);
}

export async function mailTheirLink(ctx: ActorCtx, userId: string): Promise<string> {
  const m = await person(ctx, userId);
  const link = await kept(ctx, userId);
  const service = await identity(ctx.tx);
  const r = await service.mailLink(link, await letterOf(ctx, m, await service.keyOf(link)));
  if (!r.ok) throw await refused(r.error);
  return r.value.email;
}

/** What is written down about them, and which work they do; what they no longer do goes back. */
export async function changePerson(
  ctx: ActorCtx,
  { userId, language, roleKey, at, ...to }: PersonInput & { userId: string },
): Promise<{ left: LeftWork | null; followed: FollowedRegular | null }> {
  const m = await person(ctx, userId);
  await onlyOnce(ctx, to.phone, userId);
  const service = await identity(ctx.tx);
  const r = await service.changeByLink({ userId: userId as Id }, { ...to, locale: language });
  if (!r.ok) throw await refused(r.error);
  const left = roleKey === m.roleKey ? null : await changeRole(ctx, m.grantId, roleKey);
  const followed = at && roleKey === "cleaner" ? await cleansAt(ctx, userId, at) : null;
  return { left, followed };
}

/** Off the team: the link opens nothing any more, and what waited for them waits for anybody. */
export async function removePerson(ctx: ActorCtx, userId: string): Promise<LeftWork> {
  return removeMember(ctx, (await person(ctx, userId)).grantId);
}
