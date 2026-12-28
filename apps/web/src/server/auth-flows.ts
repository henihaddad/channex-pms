import { cache } from "react";
import { cookies } from "next/headers";
import { Id, IdentityService, signsInByLink } from "@pms/core";
import {
  DrizzleAuditWriter,
  DrizzleIdentityRepository,
  rawRows,
  sql,
  withoutTenant,
  withTenant,
  type Tx,
} from "@pms/db";
import { resolveLocale } from "../i18n/request";
import { container } from "./container";
import { HttpProblem } from "./errors";
import {
  clearSessionCookies,
  clientIp,
  currentOrgId,
  currentSession,
  deviceFingerprint,
  requestId,
  setAccessCookie,
  setCurrentOrg,
  setSessionCookies,
  COOKIES,
} from "./session";
import { grantsIn } from "./my-rights";

export async function identity(tx: Tx): Promise<IdentityService> {
  const c = await container();
  return new IdentityService({
    repo: new DrizzleIdentityRepository(tx),
    hasher: c.hasher,
    totp: c.totp,
    crypto: c.crypto,
    mailer: c.mailer,
    clock: c.clock,
  });
}

function fail(code: string, message: string, status = 400): never {
  throw new HttpProblem(status, code, message, message);
}

export interface SignUpForm {
  email: string;
  password: string;
  name: string;
  organizationName: string;
  slug: string;
  country: string;
  currency: string;
}

/** Sign-up spans a global user row and the new tenant's rows, so the org id is allocated first (RLS). */
export async function signUpFlow(form: SignUpForm): Promise<{ orgId: Id; userId: Id }> {
  const c = await container();
  const orgId = Id.next();
  const [fp, rid, ip, locale] = await Promise.all([
    deviceFingerprint(),
    requestId(),
    clientIp(),
    resolveLocale(),
  ]);
  const result = await withTenant(
    c.db.db,
    { orgId, actor: { type: "user", id: "signup" }, requestId: rid },
    async (tx) => {
      const svc = await identity(tx);
      const r = await svc.signUp({
        orgId,
        email: form.email,
        password: form.password,
        name: form.name,
        deviceFingerprint: fp,
        organization: {
          name: form.organizationName,
          slug: form.slug,
          country: form.country,
          defaultCurrency: form.currency,
        },
        locale,
      });
      if (!r.ok) fail(r.error.code, r.error.message, 422);
      await new DrizzleAuditWriter(tx, c.sha256Hex).append({
        orgId,
        actor: { type: "user", id: r.value.user.id },
        action: "org:create",
        subject: { kind: "organization", id: orgId },
        after: { name: form.organizationName, slug: form.slug },
        surface: "web",
        requestId: rid,
        ...(ip ? { ip } : {}),
        occurredAt: c.clock.now().toString(),
      });
      return r.value;
    },
  );
  await setSessionCookies({
    userId: result.user.id,
    sessionId: result.tokens.sessionId,
    refreshToken: result.tokens.refreshToken,
    refreshExpiresAt: result.tokens.refreshExpiresAt,
    orgId,
  });
  return { orgId, userId: result.user.id };
}

export type LoginOutcome = { kind: "session"; orgId: Id | null } | { kind: "totp_required" };

/** The six digits come next: the browser keeps what the password, or a link, has earned so far. */
async function askForCode(challengeToken: string): Promise<void> {
  (await cookies()).set("pms_totp", challengeToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 300,
  });
}

export async function loginFlow(email: string, password: string): Promise<LoginOutcome> {
  const c = await container();
  const fp = await deviceFingerprint();
  const r = await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).login(email, password, fp),
  );
  if (!r.ok) fail(r.error.code, r.error.message, r.error.code === "identity.locked" ? 423 : 401);
  if (r.value.kind === "totp_required") {
    await askForCode(r.value.challengeToken);
    return { kind: "totp_required" };
  }
  const orgId = await pickOrg(r.value.user.id);
  await keepLanguage(r.value.user, await resolveLocale());
  await setSessionCookies({
    userId: r.value.user.id,
    sessionId: r.value.tokens.sessionId,
    refreshToken: r.value.tokens.refreshToken,
    refreshExpiresAt: r.value.tokens.refreshExpiresAt,
    ...(orgId ? { orgId } : {}),
  });
  return { kind: "session", orgId };
}

/**
 * Mails to the team come in the language of the account (spec 13 §13.8), and that is the one
 * somebody reads the console in: what was on the screen when they signed in, until they pick
 * another from the header.
 */
export async function keepLanguage(user: { id: Id; locale?: string }, locale: string) {
  if (user.locale === locale) return;
  const c = await container();
  await withoutTenant(c.db.db, (tx) =>
    new DrizzleIdentityRepository(tx).updateUser(user.id, { locale }),
  );
}

/**
 * Request a sign-in link by email; the answer never says whether the email exists.
 * `owner_portal` is the owner portal's only sign-in (spec 17 §17.5); `login` is the
 * console's "Email me a sign-in link", which stands in for the password only.
 */
export async function requestMagicLinkFlow(
  email: string,
  locale: string,
  purpose: "owner_portal" | "login" = "owner_portal",
): Promise<void> {
  const c = await container();
  await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).requestMagicLink(email, purpose, locale),
  );
}

/**
 * Consume a sign-in link and say where to go next: the owner portal for an owner link,
 * the console for a console link, the TOTP step when the user has a second factor.
 */
export async function magicLinkFlow(token: string): Promise<{ next: "/owner" | "/" | "/totp" }> {
  const c = await container();
  const fp = await deviceFingerprint();
  const r = await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).consumeMagicLink(token, fp),
  );
  if (!r.ok) fail(r.error.code, r.error.message, 401);
  const v = r.value;
  if (v.kind === "totp_required") {
    await askForCode(v.challengeToken);
    return { next: "/totp" };
  }
  const ownerLink = v.purpose === "owner_portal";
  // somebody may own places with one manager and work for another: this link is for their places
  const [ownerRow] = ownerLink
    ? await withoutTenant(c.db.db, (tx) =>
        rawRows<{ org_id: string }>(
          tx,
          sql`select org_id from owner where user_id = ${v.user.id} and archived_at is null order by created_at limit 1`,
        ),
      )
    : [];
  const orgId = (ownerRow?.org_id as Id | undefined) ?? (await pickOrg(v.user.id));
  // an owner's language was chosen by whoever looks after their homes, statements included
  if (!ownerLink) await keepLanguage(v.user, await resolveLocale());
  await setSessionCookies({
    userId: v.user.id,
    sessionId: v.tokens.sessionId,
    refreshToken: v.tokens.refreshToken,
    refreshExpiresAt: v.tokens.refreshExpiresAt,
    ...(orgId ? { orgId } : {}),
  });
  return { next: ownerLink ? "/owner" : "/" };
}

export async function totpFlow(code: string): Promise<{ orgId: Id | null }> {
  const c = await container();
  const jar = await cookies();
  const challenge = jar.get("pms_totp")?.value;
  if (!challenge) fail("identity.challenge_invalid", "Login challenge expired", 401);
  const r = await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).completeTotpLogin(challenge, code),
  );
  if (!r.ok) fail(r.error.code, r.error.message, 401);
  jar.delete("pms_totp");
  const orgId = await pickOrg(r.value.user.id);
  await keepLanguage(r.value.user, await resolveLocale());
  await setSessionCookies({
    userId: r.value.user.id,
    sessionId: r.value.tokens.sessionId,
    refreshToken: r.value.tokens.refreshToken,
    refreshExpiresAt: r.value.tokens.refreshExpiresAt,
    ...(orgId ? { orgId } : {}),
  });
  return { orgId };
}

export async function refreshFlow(): Promise<boolean> {
  const c = await container();
  const jar = await cookies();
  const token = jar.get(COOKIES.refresh)?.value;
  if (!token) return false;
  const fp = await deviceFingerprint();
  const r = await withoutTenant(c.db.db, async (tx) => (await identity(tx)).refresh(token, fp));
  if (!r.ok) {
    await clearSessionCookies();
    return false;
  }
  const session = await withoutTenant(c.db.db, (tx) =>
    new DrizzleIdentityRepository(tx).findSessionById(r.value.sessionId),
  );
  if (!session) return false;
  if (r.value.refreshToken === null) {
    // another tab rotated this token a moment ago and the browser already holds the new one
    await setAccessCookie(session.userId, r.value.sessionId);
    return true;
  }
  await setSessionCookies({
    userId: session.userId,
    sessionId: r.value.sessionId,
    refreshToken: r.value.refreshToken,
    refreshExpiresAt: r.value.refreshExpiresAt,
  });
  return true;
}

export async function logoutFlow(): Promise<void> {
  const c = await container();
  const s = await currentSession();
  if (s)
    await withoutTenant(c.db.db, async (tx) => (await identity(tx)).revokeSession(s.sessionId));
  await clearSessionCookies();
}

/** What the page behind an invitation says; `known` when the address has an account already. */
export interface InvitationDetails {
  org: string;
  email: string;
  roleKey: string | null;
  by: string | null;
  known: boolean;
  /** Somebody who comes rarely, from a phone: a password is theirs to choose or to leave. */
  byLink: boolean;
}

/** The invitation a link leads to, or null when it was used, replaced, withdrawn or ran out. */
export async function invitationDetails(
  orgId: string,
  token: string,
): Promise<InvitationDetails | null> {
  if (!Id.is(orgId)) return null;
  const c = await container();
  return withTenant(c.db.db, { orgId, actor: { type: "user", id: "invitee" } }, async (tx) => {
    const found = await (await identity(tx)).invitationFor(token);
    if (!found) return null;
    const { invitation, user } = found;
    const [org] = await rawRows<{ name: string; by: string | null }>(
      tx,
      sql`select o.name, (select u.name from "user" u where u.id = ${invitation.createdBy}) as by from organization o where o.id = ${orgId}`,
    );
    return {
      org: org?.name ?? "",
      by: org?.by ?? null,
      email: invitation.email,
      roleKey: invitation.intendedGrant.roleKey,
      known: user !== null,
      byLink: signsInByLink(invitation.intendedGrant.roleKey),
    };
  });
}

export async function acceptInviteFlow(
  orgId: Id,
  token: string,
  acceptor: { name: string; password?: string; locale: string },
): Promise<{ next: "/" | "/totp" }> {
  const c = await container();
  const [fp, rid] = await Promise.all([deviceFingerprint(), requestId()]);
  const r = await withTenant(
    c.db.db,
    { orgId, actor: { type: "user", id: "invitee" }, requestId: rid },
    async (tx) => {
      const res = await (
        await identity(tx)
      ).acceptInvitation(token, { ...acceptor, deviceFingerprint: fp });
      if (!res.ok) fail(res.error.code, res.error.message, 422);
      await new DrizzleAuditWriter(tx, c.sha256Hex).append({
        orgId,
        actor: { type: "user", id: res.value.user.id },
        action: "member:accept_invitation",
        subject: { kind: "grant", id: res.value.grant.id },
        after: { roleKey: res.value.grant.roleKey, scopeType: res.value.grant.scopeType },
        surface: "web",
        requestId: rid,
        occurredAt: c.clock.now().toString(),
      });
      return res.value;
    },
  );
  if (r.entry.kind === "totp_required") {
    await askForCode(r.entry.challengeToken);
    await setCurrentOrg(orgId);
    return { next: "/totp" };
  }
  await setSessionCookies({
    userId: r.user.id,
    sessionId: r.entry.tokens.sessionId,
    refreshToken: r.entry.tokens.refreshToken,
    refreshExpiresAt: r.entry.tokens.refreshExpiresAt,
    orgId,
  });
  return { next: "/" };
}

/** The signed-in person's name and email, for the account row in the rail. */
async function currentUserProfileUncached(
  userId: Id,
): Promise<{ name: string; email: string } | null> {
  const c = await container();
  const u = await withoutTenant(c.db.db, (tx) =>
    new DrizzleIdentityRepository(tx).findUserById(userId),
  );
  return u ? { name: u.name, email: u.email } : null;
}

/** Once per request: the layout and the page share it (React `cache`). */
export const currentUserProfile = cache(currentUserProfileUncached);

/** The signed-in person's role in an organization, for the account line in the rail ("Owner · Coastal Stays"). */
async function currentRoleKeyUncached(userId: Id, orgId: Id): Promise<string | null> {
  const mine = (await grantsIn(userId, orgId)).flatMap((g) => (g.roleKey ? [g.roleKey] : []));
  const order = [
    "org_owner",
    "org_admin",
    "portfolio_manager",
    "property_manager",
    "revenue_manager",
    "finance",
    "reservations_agent",
    "guest_relations",
    "ops_coordinator",
    "maintenance_tech",
    "cleaner",
    "owner",
    "viewer",
  ];
  return order.find((r) => mine.includes(r)) ?? mine[0] ?? null;
}

/** Once per request: the layout and the page share it (React `cache`). */
export const currentRoleKey = cache(currentRoleKeyUncached);

async function membershipsUncached(
  userId: Id,
): Promise<Array<{ orgId: Id; name: string; slug: string }>> {
  const c = await container();
  return withoutTenant(c.db.db, (tx) => new DrizzleIdentityRepository(tx).listMemberships(userId));
}

/** Once per request: the layout and the page share it (React `cache`). */
export const memberships = cache(membershipsUncached);

/** Where somebody lands: the organization this browser was in, else the one they joined last. */
async function pickOrg(userId: Id): Promise<Id | null> {
  const [list, last] = await Promise.all([memberships(userId), currentOrgId()]);
  return (list.find((m) => m.orgId === last) ?? list[0])?.orgId ?? null;
}

/** Step-up (spec 02 §2.6): re-enter the password; the session carries `step_up_at` for five minutes. */
export async function stepUpFlow(password: string): Promise<void> {
  const session = await currentSession();
  if (!session) fail("unauthenticated", "Sign in required", 401);
  const c = await container();
  const r = await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).stepUp(session.sessionId, password),
  );
  if (!r.ok) fail(r.error.code, r.error.message, 403);
}
