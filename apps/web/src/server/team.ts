import { getTranslations } from "next-intl/server";
import { evaluate, SYSTEM_ROLES, type Permission, type SystemRole } from "@pms/authz";
import type { DomainError, GrantRecord, Id, Invitation } from "@pms/core";
import {
  DrizzleIdentityRepository,
  DrizzleTeamRepository,
  evaluated,
  rawRows,
  sql,
  type LeftWork,
  type MemberRow,
} from "@pms/db";
import { dateThere } from "@/lib/format";
import { identity } from "./auth-flows";
import { container } from "./container";
import { Refusal } from "./errors";
import { portfolioZone } from "./portfolio-day";
import { givingOf, rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/** The roles of a team. An owner of places is invited from the owners' page, with their places. */
export const TEAM_ROLES = SYSTEM_ROLES.filter((r): r is TeamRole => r !== "owner");
export type TeamRole = Exclude<SystemRole, "owner">;

export interface TeamMember extends MemberRow {
  me: boolean;
  mayChange: boolean;
  mayRemove: boolean;
}

export interface OpenInvitation {
  id: string;
  email: string;
  roleKey: string | null;
  /** The last day it works, or the day it stopped working. */
  until: string;
  over: boolean;
  /** Whether the person looking may send it again or take it back. */
  mine: boolean;
}

export interface Team {
  members: TeamMember[];
  invitations: OpenInvitation[];
  /** How many owners sign in to see their places. */
  owners: number;
  /** The roles the person looking may give, the widest first; none when they may not invite. */
  roles: TeamRole[];
  mayOpenOwners: boolean;
}

/** An invitation nobody used is still worth a line for a month after it ran out. */
const FORGET_AFTER_DAYS = 30;

/** Everybody on the team and what the person looking may do about each (spec 02 §2.2). */
export async function team(ctx: ActorCtx): Promise<Team> {
  const c = await container();
  const repo = new DrizzleTeamRepository(ctx.tx, ctx.orgId);
  const members = await repo.members();
  const open = await new DrizzleIdentityRepository(ctx.tx).openInvitations(ctx.orgId);
  const owners = await repo.ownerLogins();
  const may = await rightsOf(ctx);
  const giving = await givingOf(ctx);
  const gives = (role: string | null) => giving((role ?? "org_owner") as SystemRole);
  const zone = await portfolioZone(ctx);
  const nowMs = c.clock.now().epochMilliseconds;
  const forgotten = nowMs - FORGET_AFTER_DAYS * 86_400_000;
  return {
    members: members.map((m) => {
      const me = m.userId === ctx.userId;
      return {
        ...m,
        me,
        mayChange: !me && may("member:update_role") && gives(m.roleKey),
        mayRemove: !me && may("member:remove") && gives(m.roleKey),
      };
    }),
    invitations: open
      .filter((i) => Date.parse(i.expiresAt) > forgotten)
      .map((i) => ({
        id: i.id,
        email: i.email,
        roleKey: i.intendedGrant.roleKey,
        until: dateThere(new Date(i.expiresAt).toISOString(), zone),
        over: Date.parse(i.expiresAt) <= nowMs,
        mine: may("member:invite") && gives(i.intendedGrant.roleKey),
      })),
    owners,
    roles: TEAM_ROLES.filter((r) => giving(r) && may("member:invite")),
    mayOpenOwners: may("owner:read"),
  };
}

const PROBLEMS = {
  "identity.already_member": "already",
  "identity.last_org_owner": "lastOwner",
  "identity.self_lockout": "selfLockout",
  "identity.own_role": "ownRole",
  "identity.link_role": "linkRole",
} as const;

/** A refusal in the words of the page, with the status an API would answer with. */
async function refused(
  error: DomainError,
  otherwise: "invite" | "role" | "remove",
): Promise<never> {
  const t = await getTranslations("members.errors");
  const key = error.code in PROBLEMS ? PROBLEMS[error.code as keyof typeof PROBLEMS] : otherwise;
  throw new Refusal(409, error.code, t(key, { name: String(error.details?.name ?? "") }));
}

const no = async (status: number, code: string, key: "mayNot" | "notFound" | "gone") =>
  new Refusal(status, code, (await getTranslations("members.errors"))(key));

/** Nobody gives or takes a role that can do more than their own (RBAC-11). */
async function mustGive(ctx: ActorCtx, roleKey: string | null): Promise<void> {
  if (!(await givingOf(ctx))((roleKey ?? "org_owner") as SystemRole))
    throw await no(403, "role_beyond_own", "mayNot");
}

/** The words of the invitation: whose team, which role, and who asks, in the language chosen for it. */
async function letter(ctx: ActorCtx, roleKey: string | null, locale: string) {
  const [org] = await rawRows<{ name: string; by: string | null }>(
    ctx.tx,
    sql`select o.name, (select u.name from "user" u where u.id = ${ctx.userId}) as by from organization o where o.id = ${ctx.orgId}`,
  );
  const t = await getTranslations({ locale, namespace: "members.roles" });
  return {
    locale,
    orgName: org?.name ?? "",
    ...(roleKey && t.has(roleKey as "viewer") ? { role: t(roleKey as "viewer") } : {}),
    ...(org?.by ? { by: org.by } : {}),
    zone: await portfolioZone(ctx),
  };
}

export async function invite(
  ctx: ActorCtx,
  input: { email: string; roleKey: TeamRole; locale: string },
): Promise<void> {
  await mustGive(ctx, input.roleKey);
  const r = await (
    await identity(ctx.tx)
  ).invite({
    orgId: ctx.orgId,
    email: input.email,
    invitedBy: ctx.userId,
    letter: await letter(ctx, input.roleKey, input.locale),
    grant: {
      roleKey: input.roleKey,
      customRoleId: null,
      scopeType: "organization",
      scopeId: ctx.orgId,
      overrides: null,
      expiresAt: null,
    },
  });
  if (!r.ok) await refused(r.error, "invite");
}

/** An invitation of this organization nobody has accepted, if the person may act on it. */
async function openInvitation(ctx: ActorCtx, id: string): Promise<Invitation> {
  const all = await new DrizzleIdentityRepository(ctx.tx).openInvitations(ctx.orgId);
  const found = all.find((i) => i.id === id);
  if (!found) throw await no(404, "not_found", "gone");
  await mustGive(ctx, found.intendedGrant.roleKey);
  return found;
}

export async function inviteAgain(ctx: ActorCtx, id: string): Promise<string> {
  const i = await openInvitation(ctx, id);
  const words = await letter(ctx, i.intendedGrant.roleKey, i.locale);
  await (await identity(ctx.tx)).inviteAgain(i, ctx.userId, words);
  return i.email;
}

export async function withdrawInvitation(ctx: ActorCtx, id: string): Promise<string> {
  const i = await openInvitation(ctx, id);
  await new DrizzleIdentityRepository(ctx.tx).withdrawInvitation(i.id);
  return i.email;
}

/** Somebody's live access here, if the person may act on it. */
async function access(ctx: ActorCtx, grantId: string): Promise<GrantRecord> {
  const [g] = await rawRows<{ userId: string }>(
    ctx.tx,
    sql`select subject_id as "userId" from "grant" where id = ${grantId} and org_id = ${ctx.orgId} and subject_type = 'user' and revoked_at is null for update`,
  );
  const grants = g
    ? await new DrizzleIdentityRepository(ctx.tx).listGrantsForSubject("user", g.userId as Id)
    : [];
  const found = grants.find((x) => x.id === grantId);
  if (!found) throw await no(404, "not_found", "notFound");
  await mustGive(ctx, found.roleKey);
  return found;
}

/** What they can no longer do goes back to nobody, so it is on the board and not lost with them. */
async function handBack(ctx: ActorCtx, userId: Id): Promise<LeftWork> {
  const ids = new DrizzleIdentityRepository(ctx.tx);
  const grants = evaluated(await ids.listGrantsForSubject("user", userId));
  const target = { kind: "organization", id: ctx.orgId } as const;
  const graph = { orgId: ctx.orgId, groupProperties: new Map<string, Set<string>>() };
  const still = (permission: Permission) => evaluate({ grants, permission, target, graph }).allow;
  return new DrizzleTeamRepository(ctx.tx, ctx.orgId).handBack(userId, {
    cleans: still("turnover:complete"),
    repairs: still("maintenance:update"),
    conversations: still("message:send"),
  });
}

export async function changeRole(
  ctx: ActorCtx,
  grantId: string,
  roleKey: TeamRole,
): Promise<LeftWork> {
  const grant = await access(ctx, grantId);
  await mustGive(ctx, roleKey);
  const r = await (await identity(ctx.tx)).changeRole(grant, roleKey, ctx.userId);
  if (!r.ok) return refused(r.error, "role");
  return handBack(ctx, grant.subjectId);
}

export async function removeMember(ctx: ActorCtx, grantId: string): Promise<LeftWork> {
  const grant = await access(ctx, grantId);
  const r = await (await identity(ctx.tx)).revokeGrant(grant, ctx.userId);
  if (!r.ok) return refused(r.error, "remove");
  return handBack(ctx, grant.subjectId);
}
