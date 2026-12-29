import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { evaluate, type Grant, type Permission, type RoleKey, type ScopeGraph } from "@pms/authz";
import {
  USUAL_KEEP_MONTHS,
  type GrantRecord,
  type IdentityRepository,
  type Invitation,
  type MagicLink,
  type Organization,
  type PersonalLink,
  type Session,
  type User,
  type Id,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

/** Stored grants as the evaluator takes them (spec 02 §2.4). A custom role allows only what its overrides say. */
export const evaluated = (
  grants: ReadonlyArray<
    Pick<GrantRecord, "roleKey" | "scopeType" | "scopeId" | "overrides" | "expiresAt">
  >,
): Grant[] =>
  grants.map((g) => ({
    role: g.roleKey
      ? (g.roleKey as RoleKey)
      : {
          custom: {
            key: "custom",
            allow: new Set(),
            stepUp: new Set(),
            rowFilter: new Map(),
            grantable: new Set(),
            maxScope: new Map(),
          },
        },
    scope: { kind: g.scopeType, id: g.scopeId },
    ...(g.overrides
      ? {
          overrides: {
            ...(g.overrides.allow ? { allow: g.overrides.allow as Permission[] } : {}),
            ...(g.overrides.deny ? { deny: g.overrides.deny as Permission[] } : {}),
          },
        }
      : {}),
    expiresAt: g.expiresAt,
  }));

const NO_GROUPS: ScopeGraph["groupProperties"] = new Map();

/** The right to something in the whole organization; one's own rows only is none here (RBAC-10). */
export const overTheWhole =
  (grants: readonly Grant[], orgId: string, now?: string) =>
  (permission: Permission): boolean => {
    const d = evaluate({
      grants,
      permission,
      target: { kind: "organization", id: orgId },
      // a group never covers the organization, so nobody has to look up what is in it
      graph: { orgId, groupProperties: NO_GROUPS },
      ...(now ? { now } : {}),
    });
    return d.allow && !d.rowFilter;
  };

/** Which places every group of the organization holds (spec 02 §2.1). */
export async function scopeGraph(tx: Tx, orgId: string): Promise<ScopeGraph> {
  const rows = await rawRows<{ group: string; property: string }>(
    tx,
    sql`select group_id as "group", property_id as property from property_group_membership where org_id = ${orgId}`,
  );
  const groupProperties = new Map<string, Set<string>>();
  for (const r of rows)
    groupProperties.set(r.group, (groupProperties.get(r.group) ?? new Set()).add(r.property));
  return { orgId, groupProperties };
}

/**
 * Identity repository over a transaction. Global tables (user, session,
 * magic_link) are reachable from any transaction; org tables only inside the
 * matching tenant context (RLS), which is why sign-up runs `withoutTenant` for
 * the user row and then `withTenant` for the organization's rows.
 */
export class DrizzleIdentityRepository implements IdentityRepository {
  constructor(private readonly tx: Tx) {}

  async findUserByEmail(email: string): Promise<User | null> {
    const [row] = await this.tx
      .select()
      .from(s.user)
      .where(eq(sql`lower(${s.user.email})`, email.toLowerCase()))
      .limit(1);
    return row ? toUser(row) : null;
  }

  async findUserById(id: Id): Promise<User | null> {
    const [row] = await this.tx.select().from(s.user).where(eq(s.user.id, id)).limit(1);
    return row ? toUser(row) : null;
  }

  async createUser(u: User): Promise<void> {
    await this.tx.insert(s.user).values({
      id: u.id,
      email: u.email,
      name: u.name,
      locale: u.locale,
      passwordHash: u.passwordHash,
      totpSecretEnc: u.totpSecretSealed,
      totpEnabled: u.totpEnabled,
      failedLoginCount: u.failedLoginCount,
      lockedUntil: u.lockedUntil,
      lastLoginAt: u.lastLoginAt,
    });
  }

  async updateUser(id: Id, patch: Partial<Omit<User, "id" | "email">>): Promise<void> {
    await this.tx
      .update(s.user)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
        ...(patch.passwordHash !== undefined ? { passwordHash: patch.passwordHash } : {}),
        ...(patch.totpSecretSealed !== undefined ? { totpSecretEnc: patch.totpSecretSealed } : {}),
        ...(patch.totpEnabled !== undefined ? { totpEnabled: patch.totpEnabled } : {}),
        ...(patch.failedLoginCount !== undefined
          ? { failedLoginCount: patch.failedLoginCount }
          : {}),
        ...(patch.lockedUntil !== undefined ? { lockedUntil: patch.lockedUntil } : {}),
        ...(patch.lastLoginAt !== undefined ? { lastLoginAt: patch.lastLoginAt } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(s.user.id, id));
  }

  async createOrganization(o: Organization): Promise<void> {
    await this.tx.insert(s.organization).values({
      id: o.id,
      name: o.name,
      slug: o.slug,
      country: o.country,
      defaultCurrency: o.defaultCurrency,
      locale: o.locale,
      state: o.state,
      // a new account starts with the usual time (spec 13 §13.4); one from before decides itself
      settings: { guests_kept_months: String(USUAL_KEEP_MONTHS) },
    });
  }

  async isSlugTaken(slug: string): Promise<boolean> {
    // organization is RLS-protected; slug uniqueness is enforced by the unique index, this is a courtesy check
    const res = await this.tx.execute(sql`select 1 from organization where slug = ${slug} limit 1`);
    return rowsOf(res).length > 0;
  }

  async createGrant(g: GrantRecord): Promise<void> {
    await this.tx.insert(s.grant).values({
      id: g.id,
      orgId: g.orgId,
      subjectType: g.subjectType,
      subjectId: g.subjectId,
      roleKey: g.roleKey,
      customRoleId: g.customRoleId,
      scopeType: g.scopeType,
      scopeId: g.scopeId,
      overrides: g.overrides,
      expiresAt: g.expiresAt,
      createdBy: g.createdBy,
    });
    if (g.subjectType === "user") {
      await this.tx
        .insert(s.orgMembership)
        .values({ userId: g.subjectId, orgId: g.orgId })
        .onConflictDoNothing();
    }
  }

  async listGrantsForSubject(
    subjectType: GrantRecord["subjectType"],
    subjectId: Id,
  ): Promise<GrantRecord[]> {
    const rows = await this.tx
      .select()
      .from(s.grant)
      .where(
        and(
          eq(s.grant.subjectType, subjectType),
          eq(s.grant.subjectId, subjectId),
          isNull(s.grant.revokedAt),
        ),
      );
    return rows.map(toGrant);
  }

  async revokeGrant(id: Id, at: string): Promise<void> {
    await this.tx.update(s.grant).set({ revokedAt: at }).where(eq(s.grant.id, id));
  }

  async countActiveOrgOwners(orgId: Id, excludingGrantId?: Id): Promise<number> {
    const rows = await this.tx
      .select({ id: s.grant.id })
      .from(s.grant)
      .where(
        and(eq(s.grant.orgId, orgId), eq(s.grant.roleKey, "org_owner"), isNull(s.grant.revokedAt)),
      );
    return rows.filter((r) => r.id !== excludingGrantId).length;
  }

  async createInvitation(i: Invitation): Promise<void> {
    await this.tx.insert(s.invitation).values({
      id: i.id,
      orgId: i.orgId,
      email: i.email,
      intendedGrant: i.intendedGrant,
      tokenHash: i.tokenHash,
      locale: i.locale,
      expiresAt: i.expiresAt,
      acceptedAt: i.acceptedAt,
      createdBy: i.createdBy,
    });
  }

  async findInvitationByTokenHash(hash: string): Promise<Invitation | null> {
    const [row] = await this.tx
      .select()
      .from(s.invitation)
      .where(eq(s.invitation.tokenHash, hash))
      .limit(1);
    return row ? toInvitation(row) : null;
  }

  async openInvitations(orgId: Id): Promise<Invitation[]> {
    const rows = await this.tx
      .select()
      .from(s.invitation)
      .where(and(eq(s.invitation.orgId, orgId), isNull(s.invitation.acceptedAt)))
      .orderBy(desc(s.invitation.createdAt), desc(s.invitation.id));
    return rows.map(toInvitation);
  }

  async renewInvitation(
    id: Id,
    link: Pick<Invitation, "tokenHash" | "expiresAt" | "createdBy">,
  ): Promise<void> {
    await this.tx.update(s.invitation).set(link).where(eq(s.invitation.id, id));
  }

  async withdrawInvitation(id: Id): Promise<void> {
    await this.tx
      .delete(s.invitation)
      .where(and(eq(s.invitation.id, id), isNull(s.invitation.acceptedAt)));
  }

  async markInvitationAccepted(id: Id, at: string): Promise<void> {
    await this.tx.update(s.invitation).set({ acceptedAt: at }).where(eq(s.invitation.id, id));
  }

  async createPersonalLink(l: PersonalLink): Promise<void> {
    const { tokenSealed, ...link } = l;
    await this.tx.insert(s.personalLink).values({ ...link, tokenEnc: tokenSealed });
  }

  async findPersonalLink(userId: Id): Promise<PersonalLink | null> {
    const [row] = await this.tx
      .select()
      .from(s.personalLink)
      .where(eq(s.personalLink.userId, userId))
      .limit(1);
    return row ? toPersonalLink(row) : null;
  }

  async changePersonalLink(userId: Id, to: Pick<PersonalLink, "phone" | "email">): Promise<void> {
    await this.tx
      .update(s.personalLink)
      .set({ phone: to.phone, email: to.email, updatedAt: sql`now()` })
      .where(eq(s.personalLink.userId, userId));
  }

  async renewPersonalLink(
    userId: Id,
    key: Pick<PersonalLink, "tokenHash" | "tokenSealed">,
  ): Promise<void> {
    await this.tx
      .update(s.personalLink)
      .set({
        ...{ tokenHash: key.tokenHash, tokenEnc: key.tokenSealed },
        ...{ seenAt: null, updatedAt: sql`now()` },
      })
      .where(eq(s.personalLink.userId, userId));
    await this.forgetPhones(userId);
  }

  async endPersonalLink(userId: Id): Promise<void> {
    const gone = await this.tx
      .delete(s.personalLink)
      .where(eq(s.personalLink.userId, userId))
      .returning({ userId: s.personalLink.userId });
    if (gone.length > 0) await this.forgetPhones(userId);
  }

  /** The phones that came with the link show nothing more (spec 09 §9.11). */
  private async forgetPhones(userId: Id): Promise<void> {
    await this.tx
      .delete(s.pushDevice)
      .where(and(eq(s.pushDevice.userId, userId), isNull(s.pushDevice.sessionId)));
  }

  async createSession(x: Session): Promise<void> {
    await this.tx.insert(s.session).values({
      id: x.id,
      userId: x.userId,
      refreshHash: x.refreshHash,
      deviceFingerprint: x.deviceFingerprint,
      expiresAt: x.expiresAt,
      lastSeenAt: x.lastSeenAt,
      stepUpAt: x.stepUpAt,
      revokedAt: x.revokedAt,
    });
  }

  async findSessionByRefreshHash(hash: string): Promise<Session | null> {
    const [row] = await this.tx
      .select()
      .from(s.session)
      .where(eq(s.session.refreshHash, hash))
      .limit(1);
    return row ? toSession(row) : null;
  }

  async findSessionByPrevRefreshHash(hash: string): Promise<Session | null> {
    const [row] = await this.tx
      .select()
      .from(s.session)
      .where(eq(s.session.prevRefreshHash, hash))
      .limit(1);
    return row ? toSession(row) : null;
  }

  async findSessionById(id: Id): Promise<Session | null> {
    const [row] = await this.tx.select().from(s.session).where(eq(s.session.id, id)).limit(1);
    return row ? toSession(row) : null;
  }

  async updateSession(id: Id, patch: Partial<Omit<Session, "id" | "userId">>): Promise<void> {
    await this.tx.update(s.session).set(patch).where(eq(s.session.id, id));
    // a browser that was signed out of shows no more notices (spec 09 §9.11)
    if (patch.revokedAt) await this.tx.delete(s.pushDevice).where(eq(s.pushDevice.sessionId, id));
  }

  async revokeAllSessions(userId: Id, at: string): Promise<void> {
    await this.tx
      .update(s.session)
      .set({ revokedAt: at })
      .where(and(eq(s.session.userId, userId), isNull(s.session.revokedAt)));
    await this.tx.delete(s.pushDevice).where(eq(s.pushDevice.userId, userId));
  }

  async createMagicLink(l: MagicLink): Promise<void> {
    await this.tx.insert(s.magicLink).values({
      id: l.id,
      email: l.email,
      purpose: l.purpose,
      tokenHash: l.tokenHash,
      payload: l.payload,
      expiresAt: l.expiresAt,
      usedAt: l.usedAt,
    });
  }

  async consumeMagicLink(tokenHash: string, now: string): Promise<MagicLink | null> {
    const rows = await this.tx
      .update(s.magicLink)
      .set({ usedAt: now })
      .where(
        and(
          eq(s.magicLink.tokenHash, tokenHash),
          isNull(s.magicLink.usedAt),
          sql`${s.magicLink.expiresAt} > ${now}`,
        ),
      )
      .returning();
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id as Id,
      email: row.email,
      purpose: row.purpose as MagicLink["purpose"],
      tokenHash: row.tokenHash,
      payload: row.payload as Record<string, unknown>,
      expiresAt: row.expiresAt,
      usedAt: row.usedAt,
    };
  }

  /**
   * The organizations somebody can open today, the one they joined last first: whoever left one
   * team for another lands with the new one (global index, no tenant context needed).
   */
  async listMemberships(userId: Id): Promise<Array<{ orgId: Id; name: string; slug: string }>> {
    return rawRows<{ orgId: Id; name: string; slug: string }>(
      this.tx,
      sql`select o.id as "orgId", o.name, o.slug from org_membership m join organization o on o.id = m.org_id
          join lateral (select max(g.created_at) as since from "grant" g
            where g.org_id = m.org_id and g.subject_type = 'user' and g.subject_id = m.user_id
              and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())) live on live.since is not null
        where m.user_id = ${userId} order by live.since desc, o.id`,
    );
  }
}

function toUser(row: typeof s.user.$inferSelect): User {
  return {
    id: row.id as Id,
    email: row.email,
    name: row.name,
    locale: row.locale,
    passwordHash: row.passwordHash,
    totpSecretSealed: row.totpSecretEnc,
    totpEnabled: row.totpEnabled,
    failedLoginCount: row.failedLoginCount,
    lockedUntil: row.lockedUntil,
    lastLoginAt: row.lastLoginAt,
  };
}

function toInvitation(row: typeof s.invitation.$inferSelect): Invitation {
  return {
    id: row.id as Id,
    orgId: row.orgId as Id,
    email: row.email,
    intendedGrant: row.intendedGrant as Invitation["intendedGrant"],
    tokenHash: row.tokenHash,
    locale: row.locale,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    createdBy: row.createdBy as Id | null,
  };
}

function toPersonalLink(row: typeof s.personalLink.$inferSelect): PersonalLink {
  return {
    userId: row.userId as Id,
    orgId: row.orgId as Id,
    tokenHash: row.tokenHash,
    tokenSealed: row.tokenEnc,
    phone: row.phone,
    email: row.email,
    createdBy: row.createdBy as Id | null,
  };
}

/** Who a link of somebody's own belongs to, asked before the organization is known; null for none. */
export async function personOfLink(
  tx: Tx,
  tokenHash: string,
): Promise<{ userId: Id; orgId: Id; orgName: string; name: string; locale: string } | null> {
  const [found] = await tx
    .select({
      userId: s.personalLink.userId,
      orgId: s.personalLink.orgId,
      orgName: s.organization.name,
      name: s.user.name,
      locale: s.user.locale,
    })
    .from(s.personalLink)
    .innerJoin(s.user, eq(s.user.id, s.personalLink.userId))
    .innerJoin(s.organization, eq(s.organization.id, s.personalLink.orgId))
    .where(eq(s.personalLink.tokenHash, tokenHash))
    .limit(1);
  return found ? { ...found, userId: found.userId as Id, orgId: found.orgId as Id } : null;
}

/** They opened it: kept once an hour, because an open page asks for the day every few minutes. */
export async function sawLink(tx: Tx, userId: string, nowIso: string): Promise<void> {
  await tx
    .update(s.personalLink)
    .set({ seenAt: nowIso })
    .where(
      and(
        eq(s.personalLink.userId, userId),
        sql`(${s.personalLink.seenAt} is null or ${s.personalLink.seenAt} < ${nowIso}::timestamptz - interval '1 hour')`,
      ),
    );
}

function toGrant(row: typeof s.grant.$inferSelect): GrantRecord {
  return {
    id: row.id as Id,
    orgId: row.orgId as Id,
    subjectType: row.subjectType as GrantRecord["subjectType"],
    subjectId: row.subjectId as Id,
    roleKey: row.roleKey,
    customRoleId: row.customRoleId as Id | null,
    scopeType: row.scopeType as GrantRecord["scopeType"],
    scopeId: row.scopeId as Id,
    overrides: row.overrides,
    expiresAt: row.expiresAt,
    createdBy: row.createdBy as Id | null,
  };
}

function toSession(row: typeof s.session.$inferSelect): Session {
  return {
    id: row.id as Id,
    userId: row.userId as Id,
    refreshHash: row.refreshHash,
    prevRefreshHash: row.prevRefreshHash,
    rotatedAt: row.rotatedAt,
    deviceFingerprint: row.deviceFingerprint,
    expiresAt: row.expiresAt,
    lastSeenAt: row.lastSeenAt,
    stepUpAt: row.stepUpAt,
    revokedAt: row.revokedAt,
  };
}

function rowsOf(res: unknown): unknown[] {
  if (Array.isArray(res)) return res;
  const r = res as { rows?: unknown[] };
  return r.rows ?? [];
}
