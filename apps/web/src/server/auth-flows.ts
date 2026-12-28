import { cache } from "react";
import { cookies } from "next/headers";
import {
  Id,
  IdentityService,
  type Invitation,
  type IssuedTokens,
  type OpenInvitation,
  type SignInPurpose,
  type User,
} from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzleIdentityRepository,
  orgsOfBrowser,
  rawRows,
  silenceBrowser,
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
  thisBrowser,
  COOKIES,
} from "./session";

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
  return { kind: "session", orgId: await signedIn(r.value, "login") };
}

/** The password or the link was right, and there is a second factor: the browser holds the question. */
async function askForCode(challengeToken: string): Promise<void> {
  (await cookies()).set("pms_totp", challengeToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 300,
  });
}

/** Everything that goes with being signed in, however somebody did it. */
async function signedIn(
  v: { user: User; tokens: IssuedTokens },
  purpose: SignInPurpose,
): Promise<Id | null> {
  const c = await container();
  // the owner's group scopes every portal permission check without a database read inside the transaction (ADR-0007)
  const [home] =
    purpose === "owner_portal"
      ? await withoutTenant(c.db.db, (tx) =>
          rawRows<{ org_id: string; group_id: string | null }>(
            tx,
            sql`select org_id, group_id from owner where user_id = ${v.user.id} and archived_at is null order by created_at limit 1`,
          ),
        )
      : [];
  const orgId = (home?.org_id as Id | undefined) ?? (await pickOrg(v.user.id));
  // an owner's language was chosen by whoever looks after their homes, statements included
  if (purpose !== "owner_portal") await keepLanguage(v.user, await resolveLocale());
  await ringsOnlyFor(v.user.id);
  await setSessionCookies({
    userId: v.user.id,
    sessionId: v.tokens.sessionId,
    refreshToken: v.tokens.refreshToken,
    refreshExpiresAt: v.tokens.refreshExpiresAt,
    ...(orgId ? { orgId } : {}),
  });
  if (home?.group_id)
    (await cookies()).set(OWNER_SCOPE_COOKIE, home.group_id, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
    });
  return orgId;
}

/**
 * A phone or a shared tablet changes hands: whoever holds it now reads nothing on it that was
 * meant for the one before (spec 09 §9.13 RING-7).
 */
async function ringsOnlyFor(userId: string | null): Promise<void> {
  const [c, browser] = await Promise.all([container(), thisBrowser()]);
  if (!browser) return;
  const nowIso = c.clock.now().toString();
  for (const orgId of await withoutTenant(c.db.db, (tx) => orgsOfBrowser(tx, browser)))
    await asSystem(c.db.db, orgId, (tx) => silenceBrowser(tx, orgId, browser, nowIso, userId));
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
 * console's "Email me a sign-in link", which stands in for the password only, and
 * `new_password` the way back for whoever forgot theirs.
 */
export async function requestMagicLinkFlow(
  email: string,
  locale: string,
  purpose: SignInPurpose = "owner_portal",
): Promise<void> {
  const c = await container();
  await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).requestMagicLink(email, purpose, locale),
  );
}

const LEADS_TO: Record<SignInPurpose, string> = {
  login: "/",
  new_password: "/account",
  owner_portal: "/owner",
};

/**
 * Consume a sign-in link and say where to go next: where the link was for, and the code
 * first when the user has a second factor.
 */
export async function magicLinkFlow(token: string): Promise<{ next: string }> {
  const c = await container();
  const fp = await deviceFingerprint();
  const r = await withoutTenant(c.db.db, async (tx) =>
    (await identity(tx)).consumeMagicLink(token, fp),
  );
  if (!r.ok) fail(r.error.code, r.error.message, 401);
  const next = LEADS_TO[r.value.purpose];
  if (r.value.kind === "totp_required") {
    await askForCode(r.value.challengeToken);
    return { next: next === "/" ? "/totp" : `/totp?next=${encodeURIComponent(next)}` };
  }
  await signedIn(r.value, r.value.purpose);
  return { next };
}

export const OWNER_SCOPE_COOKIE = "pms_owner_scope";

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
  return { orgId: await signedIn(r.value, r.value.purpose) };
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
  await ringsOnlyFor(null);
  await clearSessionCookies();
}

/** What the page behind an invitation says; null when nobody can accept it any more. */
export async function readInvitation(
  orgId: string,
  token: string,
): Promise<(OpenInvitation & { org: string }) | null> {
  if (!Id.is(orgId)) return null;
  const c = await container();
  return withTenant(
    c.db.db,
    { orgId, actor: { type: "user", id: "invitee" }, requestId: await requestId() },
    async (tx) => {
      const found = await (await identity(tx)).readInvitation(token);
      const [o] = found
        ? await rawRows<{ name: string }>(
            tx,
            sql`select name from organization where id = ${orgId}`,
          )
        : [];
      return found && o ? { ...found, org: o.name } : null;
    },
  );
}

/**
 * Somebody accepts an invitation. Whoever had no way in of their own starts at once; an account that
 * has one stays closed until its holder signs in as always, and then opens in the new organization.
 */
export async function acceptInviteFlow(
  orgId: string,
  token: string,
  acceptor: { name: string; password?: string },
): Promise<{ orgId: Id; signedIn: boolean }> {
  if (!Id.is(orgId)) fail("identity.invitation_invalid", "Invitation is invalid or expired", 422);
  const c = await container();
  const [fp, rid, locale] = await Promise.all([deviceFingerprint(), requestId(), resolveLocale()]);
  const r = await withTenant(
    c.db.db,
    { orgId, actor: { type: "user", id: "invitee" }, requestId: rid },
    async (tx) => {
      const res = await (
        await identity(tx)
      ).acceptInvitation(token, { ...acceptor, locale, deviceFingerprint: fp });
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
  if (r.tokens) {
    await ringsOnlyFor(r.user.id);
    await setSessionCookies({
      userId: r.user.id,
      sessionId: r.tokens.sessionId,
      refreshToken: r.tokens.refreshToken,
      refreshExpiresAt: r.tokens.refreshExpiresAt,
      orgId,
    });
    return { orgId, signedIn: true };
  }
  // a console somebody else has open in this browser stays where it is
  const here = await currentSession();
  if (!here || here.userId === r.user.id) await setCurrentOrg(orgId);
  return { orgId, signedIn: here?.userId === r.user.id };
}

export async function inviteInTx(
  tx: Tx,
  input: {
    orgId: Id;
    email: string;
    grant: Invitation["intendedGrant"];
    invitedBy: Id;
    locale: string;
    orgName: string;
  },
) {
  const r = await (await identity(tx)).invite(input);
  if (!r.ok) fail(r.error.code, r.error.message, 422);
  return r.value;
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
  const c = await container();
  const grants = await withoutTenant(c.db.db, (tx) =>
    new DrizzleIdentityRepository(tx).listGrantsForSubject("user", userId),
  );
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
  const mine = grants.filter((g) => g.orgId === orgId && g.roleKey).map((g) => g.roleKey!);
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

/** The organization this browser was in last, when they work for it; the first of theirs otherwise. */
async function pickOrg(userId: Id): Promise<Id | null> {
  const [list, last] = await Promise.all([memberships(userId), currentOrgId()]);
  return (list.find((o) => o.orgId === last) ?? list[0])?.orgId ?? null;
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
