import { Temporal } from "temporal-polyfill";
import type { Clock } from "../shared/clock.js";
import { Id } from "../shared/id.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import type { Crypto, IdentityRepository, Mailer, PasswordHasher, TotpVerifier } from "./ports.js";
import type {
  GrantRecord,
  Invitation,
  IssuedTokens,
  RefreshedSession,
  Organization,
  Session,
  User,
} from "./types.js";

/** How long a just-rotated refresh token still works: covers parallel requests and other tabs. */
export const REFRESH_GRACE_SECONDS = 60;

export interface IdentityDeps {
  repo: IdentityRepository;
  hasher: PasswordHasher;
  totp: TotpVerifier;
  crypto: Crypto;
  mailer: Mailer;
  clock: Clock;
  config?: Partial<IdentityConfig>;
}

export interface IdentityConfig {
  /** Refresh-token lifetime. Access tokens are minted by the adapter for 15 minutes (spec 02 §2.6). */
  refreshTtlDays: number;
  invitationTtlDays: number;
  magicLinkTtlMinutes: number;
  maxFailedLogins: number;
  lockoutBaseMinutes: number;
  totpIssuer: string;
}

const DEFAULTS: IdentityConfig = {
  refreshTtlDays: 30,
  invitationTtlDays: 7,
  magicLinkTtlMinutes: 15,
  maxFailedLogins: 5,
  lockoutBaseMinutes: 15,
  totpIssuer: "Channex PMS",
};

const MIN_PASSWORD = 12;

export interface SignUpInput {
  /** Allocated by the adapter before opening the tenant transaction (RLS needs it set). */
  orgId: Id;
  email: string;
  password: string;
  name: string;
  locale?: string;
  organization: { name: string; slug: string; country: string; defaultCurrency: string };
  deviceFingerprint: string;
}

export type LoginResult =
  | { kind: "session"; tokens: IssuedTokens; user: User }
  | { kind: "totp_required"; challengeToken: string; userId: Id };

/** Where somebody signs in to: the console, or an owner's portal. */
export type SignInPurpose = "login" | "owner_portal";

/** What an invitation says to whoever opens it. */
export interface OpenInvitation {
  email: string;
  roleKey: string | null;
  /** The address signs in with a password or a second factor of its own already. */
  known: boolean;
}

/** An account that asks for something only its holder knows; one that only links open does not. */
const signsInAlready = (u: User): boolean => u.passwordHash !== null || u.totpEnabled;

/**
 * Identity: sign-up, login with lockout, TOTP, invitations, magic links and
 * rotating refresh sessions (spec 02 §2.6, spec 13 §13.5). Pure over ports.
 */
export class IdentityService {
  private readonly cfg: IdentityConfig;

  constructor(private readonly deps: IdentityDeps) {
    this.cfg = { ...DEFAULTS, ...deps.config };
  }

  private now(): string {
    return this.deps.clock.now().toString();
  }

  private plus(duration: { days?: number; minutes?: number }): string {
    const ms = (duration.days ?? 0) * 86_400_000 + (duration.minutes ?? 0) * 60_000;
    return this.deps.clock.now().add({ milliseconds: ms }).toString();
  }

  async signUp(
    input: SignUpInput,
  ): Promise<Result<{ user: User; organization: Organization; tokens: IssuedTokens }>> {
    const email = normaliseEmail(input.email);
    if (input.password.length < MIN_PASSWORD)
      return err(
        new DomainError(
          "identity.weak_password",
          `Password must be at least ${String(MIN_PASSWORD)} characters`,
        ),
      );
    if (await this.deps.repo.findUserByEmail(email))
      return err(
        new DomainError("identity.email_taken", "An account with this email already exists"),
      );
    if (await this.deps.repo.isSlugTaken(input.organization.slug))
      return err(new DomainError("identity.slug_taken", "Organization slug is taken"));

    const user: User = {
      id: Id.next(),
      email,
      name: input.name,
      locale: input.locale ?? "en",
      passwordHash: await this.deps.hasher.hash(input.password),
      totpSecretSealed: null,
      totpEnabled: false,
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: this.now(),
    };
    const organization: Organization = {
      id: input.orgId,
      ...input.organization,
      locale: user.locale,
      state: "trial",
    };
    await this.deps.repo.createUser(user);
    await this.deps.repo.createOrganization(organization);
    await this.deps.repo.createGrant({
      id: Id.next(),
      orgId: organization.id,
      subjectType: "user",
      subjectId: user.id,
      roleKey: "org_owner",
      customRoleId: null,
      scopeType: "organization",
      scopeId: organization.id,
      overrides: null,
      expiresAt: null,
      createdBy: user.id,
    });
    const tokens = await this.issueSession(user.id, input.deviceFingerprint);
    return ok({ user, organization, tokens });
  }

  async login(
    email: string,
    password: string,
    deviceFingerprint: string,
  ): Promise<Result<LoginResult>> {
    const user = await this.deps.repo.findUserByEmail(normaliseEmail(email));
    const invalid = new DomainError("identity.invalid_credentials", "Invalid email or password");
    if (!user?.passwordHash) return err(invalid);
    if (user.lockedUntil && user.lockedUntil > this.now()) {
      return err(
        new DomainError("identity.locked", "Account temporarily locked", {
          until: user.lockedUntil,
        }),
      );
    }
    if (!(await this.deps.hasher.verify(user.passwordHash, password))) {
      const failed = user.failedLoginCount + 1;
      const patch: Partial<User> = { failedLoginCount: failed };
      if (failed >= this.cfg.maxFailedLogins) {
        const minutes = this.cfg.lockoutBaseMinutes * 2 ** (failed - this.cfg.maxFailedLogins);
        patch.lockedUntil = this.plus({ minutes });
      }
      await this.deps.repo.updateUser(user.id, patch);
      return err(invalid);
    }
    await this.deps.repo.updateUser(user.id, {
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: this.now(),
    });
    return ok(await this.letIn(user, deviceFingerprint, "login"));
  }

  /**
   * The one way in for somebody who has shown a password or opened a link: with a second factor
   * switched on, neither is enough, whatever the link was asked for (spec 02 §2.6).
   */
  private async letIn(
    user: User,
    deviceFingerprint: string,
    purpose: SignInPurpose,
  ): Promise<LoginResult> {
    if (!user.totpEnabled)
      return {
        kind: "session",
        tokens: await this.issueSession(user.id, deviceFingerprint),
        user,
      };
    const challengeToken = this.deps.crypto.randomToken(32);
    await this.deps.repo.createMagicLink({
      id: Id.next(),
      email: user.email,
      purpose: "login",
      tokenHash: this.deps.crypto.sha256Hex(challengeToken),
      payload: { userId: user.id, stage: "totp", deviceFingerprint, for: purpose },
      expiresAt: this.plus({ minutes: 5 }),
      usedAt: null,
    });
    return { kind: "totp_required", challengeToken, userId: user.id };
  }

  /** The code after a password or a link; `purpose` is what the link was for, so they get where they were going. */
  async completeTotpLogin(
    challengeToken: string,
    code: string,
  ): Promise<Result<{ tokens: IssuedTokens; user: User; purpose: SignInPurpose }>> {
    const link = await this.deps.repo.consumeMagicLink(
      this.deps.crypto.sha256Hex(challengeToken),
      this.now(),
    );
    if (!link || link.payload.stage !== "totp")
      return err(new DomainError("identity.challenge_invalid", "Login challenge expired"));
    const user = await this.deps.repo.findUserById(link.payload.userId as Id);
    if (!user?.totpSecretSealed)
      return err(new DomainError("identity.challenge_invalid", "Login challenge expired"));
    const secret = await this.deps.crypto.open(user.totpSecretSealed);
    if (!this.deps.totp.verify(secret, code, this.deps.clock.now().epochMilliseconds / 1000)) {
      return err(new DomainError("identity.totp_invalid", "Invalid code"));
    }
    return ok({
      tokens: await this.issueSession(user.id, String(link.payload.deviceFingerprint)),
      user,
      purpose: link.payload.for === "owner_portal" ? "owner_portal" : "login",
    });
  }

  async beginTotpEnrolment(userId: Id): Promise<Result<{ secret: string; uri: string }>> {
    const user = await this.deps.repo.findUserById(userId);
    if (!user) return err(new DomainError("identity.not_found", "User not found"));
    const secret = this.deps.totp.generateSecret();
    await this.deps.repo.updateUser(userId, {
      totpSecretSealed: await this.deps.crypto.seal(secret),
      totpEnabled: false,
    });
    return ok({ secret, uri: this.deps.totp.uri(secret, user.email, this.cfg.totpIssuer) });
  }

  async confirmTotpEnrolment(userId: Id, code: string): Promise<Result<void>> {
    const user = await this.deps.repo.findUserById(userId);
    if (!user?.totpSecretSealed)
      return err(new DomainError("identity.totp_not_started", "Enrolment not started"));
    const secret = await this.deps.crypto.open(user.totpSecretSealed);
    if (!this.deps.totp.verify(secret, code, this.deps.clock.now().epochMilliseconds / 1000)) {
      return err(new DomainError("identity.totp_invalid", "Invalid code"));
    }
    await this.deps.repo.updateUser(userId, { totpEnabled: true });
    return ok(undefined);
  }

  /** Rotating refresh: the presented token is invalidated, a new one issued. Reuse of a rotated token revokes the session (theft signal). */
  async refresh(
    refreshToken: string,
    deviceFingerprint: string,
  ): Promise<Result<RefreshedSession>> {
    const hash = this.deps.crypto.sha256Hex(refreshToken);
    const invalid = new DomainError("identity.session_invalid", "Session expired");
    const session = await this.deps.repo.findSessionByRefreshHash(hash);
    if (!session) {
      // two tabs, or a page and its prefetch, refreshing with the same token: the loser of the
      // race keeps the session for a few seconds instead of being signed out
      const rotated = await this.deps.repo.findSessionByPrevRefreshHash(hash);
      if (
        rotated?.rotatedAt &&
        !rotated.revokedAt &&
        rotated.expiresAt > this.now() &&
        rotated.deviceFingerprint === deviceFingerprint &&
        this.withinGrace(rotated.rotatedAt)
      )
        return ok({
          sessionId: rotated.id,
          refreshToken: null,
          refreshExpiresAt: rotated.expiresAt,
        });
      return err(invalid);
    }
    if (session.revokedAt || session.expiresAt <= this.now()) return err(invalid);
    if (session.deviceFingerprint !== deviceFingerprint) {
      await this.deps.repo.updateSession(session.id, { revokedAt: this.now() });
      return err(
        new DomainError("identity.session_device_mismatch", "Session bound to another device"),
      );
    }
    // rotated a moment ago: a burst of parallel requests (prefetches, tabs) gets access tokens
    // without rotating again, so none of them is left holding a token two generations old
    if (session.rotatedAt && this.withinGrace(session.rotatedAt))
      return ok({ sessionId: session.id, refreshToken: null, refreshExpiresAt: session.expiresAt });
    const next = this.deps.crypto.randomToken(32);
    const expiresAt = this.plus({ days: this.cfg.refreshTtlDays });
    await this.deps.repo.updateSession(session.id, {
      refreshHash: this.deps.crypto.sha256Hex(next),
      prevRefreshHash: hash,
      rotatedAt: this.now(),
      expiresAt,
      lastSeenAt: this.now(),
    });
    return ok({ sessionId: session.id, refreshToken: next, refreshExpiresAt: expiresAt });
  }

  private withinGrace(rotatedAt: string): boolean {
    return Date.parse(this.now()) - Date.parse(rotatedAt) <= REFRESH_GRACE_SECONDS * 1000;
  }

  async revokeSession(sessionId: Id): Promise<void> {
    await this.deps.repo.updateSession(sessionId, { revokedAt: this.now() });
  }

  async signOutEverywhere(userId: Id): Promise<void> {
    await this.deps.repo.revokeAllSessions(userId, this.now());
  }

  /** Step-up: re-authentication within the last 5 minutes (spec 02 §2.6). */
  async stepUp(sessionId: Id, password: string): Promise<Result<void>> {
    const session = await this.deps.repo.findSessionById(sessionId);
    const user = session ? await this.deps.repo.findUserById(session.userId) : null;
    if (
      !session ||
      !user?.passwordHash ||
      !(await this.deps.hasher.verify(user.passwordHash, password))
    ) {
      return err(new DomainError("identity.invalid_credentials", "Invalid password"));
    }
    await this.deps.repo.updateSession(sessionId, { stepUpAt: this.now() });
    return ok(undefined);
  }

  isSteppedUp(session: Session): boolean {
    return (
      !!session.stepUpAt &&
      Temporal.Instant.from(session.stepUpAt).add({ minutes: 5 }).epochMilliseconds >
        this.deps.clock.now().epochMilliseconds
    );
  }

  async invite(input: {
    orgId: Id;
    email: string;
    grant: Invitation["intendedGrant"];
    invitedBy: Id;
    locale: string;
    orgName: string;
  }): Promise<Result<{ invitation: Invitation; token: string }>> {
    const refused = await this.ownersOnly(input.orgId, input.grant.roleKey, input.invitedBy);
    if (refused) return err(refused);
    const token = this.deps.crypto.randomToken(32);
    const invitation: Invitation = {
      id: Id.next(),
      orgId: input.orgId,
      email: normaliseEmail(input.email),
      intendedGrant: input.grant,
      tokenHash: this.deps.crypto.sha256Hex(token),
      expiresAt: this.plus({ days: this.cfg.invitationTtlDays }),
      acceptedAt: null,
      createdBy: input.invitedBy,
    };
    await this.deps.repo.createInvitation(invitation);
    await this.deps.mailer.send({
      to: invitation.email,
      template: "invitation",
      locale: input.locale,
      params: { org: input.orgName, token, orgId: input.orgId },
    });
    return ok({ invitation, token });
  }

  /** An invitation that can still be accepted, and the account behind its address if there is one. */
  private async invitationFor(
    token: string,
  ): Promise<{ invitation: Invitation; account: User | null } | null> {
    const invitation = await this.deps.repo.findInvitationByTokenHash(
      this.deps.crypto.sha256Hex(token),
    );
    if (!invitation || invitation.acceptedAt || invitation.expiresAt <= this.now()) return null;
    return { invitation, account: await this.deps.repo.findUserByEmail(invitation.email) };
  }

  /** What the page behind an invitation says before anybody types anything; null when it is over. */
  async readInvitation(token: string): Promise<OpenInvitation | null> {
    const found = await this.invitationFor(token);
    return found
      ? {
          email: found.invitation.email,
          roleKey: found.invitation.intendedGrant.roleKey,
          known: found.account !== null && signsInAlready(found.account),
        }
      : null;
  }

  /**
   * Accept an invitation: whoever its address belongs to is a member from now on. The link came by
   * mail and says no more than that, so it signs in nobody who has a password or a second factor of
   * their own: they are asked for those as always, and `tokens` is null. Everybody else chooses a
   * password here and starts at once (spec 02 §2.6).
   */
  async acceptInvitation(
    token: string,
    acceptor: { name: string; password?: string; locale?: string; deviceFingerprint: string },
  ): Promise<Result<{ user: User; grant: GrantRecord; tokens: IssuedTokens | null }>> {
    const found = await this.invitationFor(token);
    if (!found)
      return err(
        new DomainError("identity.invitation_invalid", "Invitation is invalid or expired"),
      );
    const { invitation, account } = found;
    const known = account !== null && signsInAlready(account);
    if (!known && (acceptor.password?.length ?? 0) < MIN_PASSWORD)
      return err(
        new DomainError(
          "identity.weak_password",
          `Password must be at least ${String(MIN_PASSWORD)} characters`,
        ),
      );
    const user = known ? account : await this.newcomer(invitation.email, account, acceptor);
    const grant: GrantRecord = {
      id: Id.next(),
      orgId: invitation.orgId,
      subjectType: "user",
      subjectId: user.id,
      ...invitation.intendedGrant,
      createdBy: invitation.createdBy,
    };
    await this.deps.repo.createGrant(grant);
    await this.deps.repo.markInvitationAccepted(invitation.id, this.now());
    return ok({
      user,
      grant,
      tokens: known ? null : await this.issueSession(user.id, acceptor.deviceFingerprint),
    });
  }

  /** The account of somebody who had none, or one that only links could open (a property owner's). */
  private async newcomer(
    email: string,
    account: User | null,
    a: { name: string; password?: string; locale?: string },
  ): Promise<User> {
    const passwordHash = await this.deps.hasher.hash(a.password ?? "");
    if (account) {
      const patch = { name: a.name, passwordHash, lastLoginAt: this.now() };
      await this.deps.repo.updateUser(account.id, patch);
      return { ...account, ...patch };
    }
    const user: User = {
      id: Id.next(),
      email,
      name: a.name,
      locale: a.locale ?? "en",
      passwordHash,
      totpSecretSealed: null,
      totpEnabled: false,
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: this.now(),
    };
    await this.deps.repo.createUser(user);
    return user;
  }

  /** RBAC-4 and RBAC-5: an organization keeps at least one org_owner; nobody removes their own last grant. */
  async revokeGrant(grant: GrantRecord, actorUserId: Id): Promise<Result<void>> {
    const refused = await this.ownersOnly(grant.orgId, grant.roleKey, actorUserId);
    if (refused) return err(refused);
    if (
      grant.roleKey === "org_owner" &&
      (await this.deps.repo.countActiveOrgOwners(grant.orgId, grant.id)) === 0
    ) {
      return err(
        new DomainError(
          "identity.last_org_owner",
          "An organization must keep at least one owner (RBAC-4)",
        ),
      );
    }
    if (grant.subjectType === "user" && grant.subjectId === actorUserId) {
      const others = (await this.deps.repo.listGrantsForSubject("user", actorUserId)).filter(
        (g) => g.id !== grant.id && g.orgId === grant.orgId,
      );
      if (others.length === 0)
        return err(
          new DomainError(
            "identity.self_lockout",
            "You cannot remove your own last grant (RBAC-5)",
          ),
        );
    }
    await this.deps.repo.revokeGrant(grant.id, this.now());
    return ok(undefined);
  }

  /** Who owns the organization is the owners' to say: an admin has everything but that (RBAC-11). */
  private async ownersOnly(
    orgId: Id,
    role: string | null,
    actorUserId: Id,
  ): Promise<DomainError | null> {
    if (role !== "org_owner") return null;
    const own = await this.deps.repo.listGrantsForSubject("user", actorUserId);
    return own.some((g) => g.orgId === orgId && g.roleKey === "org_owner")
      ? null
      : new DomainError(
          "identity.owners_only",
          "Only an owner of the organization makes or removes an owner (RBAC-11)",
        );
  }

  /** A portal user with no password: owners and cleaners sign in by magic link only (spec 02 §2.6, spec 17 §17.5). */
  async createPasswordlessUser(input: {
    email: string;
    name: string;
    locale: string;
  }): Promise<Result<User>> {
    const email = normaliseEmail(input.email);
    if (await this.deps.repo.findUserByEmail(email))
      return err(new DomainError("identity.email_taken", "A user with this email already exists"));
    const user: User = {
      id: Id.next(),
      email,
      name: input.name,
      locale: input.locale,
      passwordHash: null,
      totpSecretSealed: null,
      totpEnabled: false,
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: null,
    };
    await this.deps.repo.createUser(user);
    return ok(user);
  }

  /** Passwordless login for owners and cleaners (spec 02 §2.6). Always answers the same way to avoid enumeration. */
  async requestMagicLink(
    email: string,
    purpose: SignInPurpose,
    locale: string,
  ): Promise<{ token: string | null }> {
    const user = await this.deps.repo.findUserByEmail(normaliseEmail(email));
    if (!user) return { token: null };
    const token = this.deps.crypto.randomToken(32);
    await this.deps.repo.createMagicLink({
      id: Id.next(),
      email: user.email,
      purpose,
      tokenHash: this.deps.crypto.sha256Hex(token),
      payload: { userId: user.id },
      expiresAt: this.plus({ minutes: this.cfg.magicLinkTtlMinutes }),
      usedAt: null,
    });
    await this.deps.mailer.send({
      to: user.email,
      template: "magic_link",
      locale,
      params: { token, purpose },
    });
    return { token };
  }

  /**
   * Consume a sign-in link. A TOTP challenge is stored as a `login` link too, but it is
   * not a sign-in link: it only completes a sign-in that was begun. A link stands in for the
   * password, never for the second factor (spec 02 §2.6).
   */
  async consumeMagicLink(
    token: string,
    deviceFingerprint: string,
  ): Promise<Result<LoginResult & { purpose: SignInPurpose }>> {
    const link = await this.deps.repo.consumeMagicLink(
      this.deps.crypto.sha256Hex(token),
      this.now(),
    );
    const invalid = new DomainError("identity.magic_link_invalid", "Link is invalid or expired");
    if (!link || link.purpose === "guest_portal" || link.payload.stage === "totp")
      return err(invalid);
    const user = await this.deps.repo.findUserById(link.payload.userId as Id);
    if (!user) return err(invalid);
    const purpose: SignInPurpose = link.purpose === "owner_portal" ? "owner_portal" : "login";
    await this.deps.repo.updateUser(user.id, { lastLoginAt: this.now() });
    return ok({ ...(await this.letIn(user, deviceFingerprint, purpose)), purpose });
  }

  private async issueSession(userId: Id, deviceFingerprint: string): Promise<IssuedTokens> {
    const refreshToken = this.deps.crypto.randomToken(32);
    const expiresAt = this.plus({ days: this.cfg.refreshTtlDays });
    const session: Session = {
      id: Id.next(),
      userId,
      refreshHash: this.deps.crypto.sha256Hex(refreshToken),
      deviceFingerprint,
      expiresAt,
      lastSeenAt: this.now(),
      stepUpAt: null,
      revokedAt: null,
    };
    await this.deps.repo.createSession(session);
    return { sessionId: session.id, refreshToken, refreshExpiresAt: expiresAt };
  }
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}
