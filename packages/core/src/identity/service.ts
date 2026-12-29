import type { LinkWork } from "../mail/link-words.js";
import type { Clock } from "../shared/clock.js";
import { Id } from "../shared/id.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import { localTime } from "../shared/zone-time.js";
import type { Crypto, IdentityRepository, Mailer, PasswordHasher, TotpVerifier } from "./ports.js";
import { passwordCountsFor } from "./step-up.js";
import type {
  GrantRecord,
  Invitation,
  IssuedTokens,
  RefreshedSession,
  Organization,
  PersonalLink,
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
/** So long is the key in a link of somebody's own: 190 bits nobody guesses. */
const LINK_KEY = 32;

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

/** What an invitation says around its link, in the language of whoever gets it. */
export interface InvitationLetter {
  locale: string;
  orgName: string;
  /** The name of the role, already in that language. */
  role?: string;
  /** Who asks. */
  by?: string;
  /** The clock of the team, which says on which day the link ends. */
  zone: string;
}

/** Where a way in leads: the console, or an owner's portal. */
export type SignInPurpose = "login" | "owner_portal";

export type LoginResult =
  | { kind: "session"; tokens: IssuedTokens; user: User }
  | { kind: "totp_required"; challengeToken: string; userId: Id };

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
    const tokens = await this.issueSession(user.id, input.deviceFingerprint, true);
    return ok({ user, organization, tokens });
  }

  async login(
    email: string,
    password: string,
    deviceFingerprint: string,
  ): Promise<Result<LoginResult>> {
    const user = await this.deps.repo.findUserByEmail(normaliseEmail(email));
    if (!user) return err(wrongPassword());
    const checked = await this.checkPassword(user, password);
    if (!checked.ok) return checked;
    await this.deps.repo.updateUser(user.id, { lastLoginAt: this.now() });
    return ok(await this.enter(user, deviceFingerprint, { typedPassword: true }));
  }

  /** The one place where a password is compared: wherever it is asked for, wrong tries lock the account. */
  private async checkPassword(user: User, password: string): Promise<Result<void>> {
    if (!user.passwordHash) return err(wrongPassword());
    if (user.lockedUntil && user.lockedUntil > this.now())
      return err(
        new DomainError("identity.locked", "Account temporarily locked", {
          until: user.lockedUntil,
        }),
      );
    if (!(await this.deps.hasher.verify(user.passwordHash, password))) {
      const failed = user.failedLoginCount + 1;
      const patch: Partial<User> = { failedLoginCount: failed };
      if (failed >= this.cfg.maxFailedLogins) {
        const minutes = this.cfg.lockoutBaseMinutes * 2 ** (failed - this.cfg.maxFailedLogins);
        patch.lockedUntil = this.plus({ minutes });
      }
      await this.deps.repo.updateUser(user.id, patch);
      return err(wrongPassword());
    }
    if (user.failedLoginCount > 0 || user.lockedUntil)
      await this.deps.repo.updateUser(user.id, { failedLoginCount: 0, lockedUntil: null });
    return ok(undefined);
  }

  /**
   * Past the password, or a link that stands in for it: signed in, or asked for the second factor
   * by somebody who set one up. Nothing gets around that one, whatever the link was for (RBAC-12).
   */
  private async enter(
    user: User,
    deviceFingerprint: string,
    {
      typedPassword,
      purpose = "login",
    }: {
      /** Not by a link: whoever opens a mailbox has not shown that they know the password. */
      typedPassword: boolean;
      purpose?: SignInPurpose;
    },
  ): Promise<LoginResult> {
    if (!user.totpEnabled)
      return {
        kind: "session",
        tokens: await this.issueSession(user.id, deviceFingerprint, typedPassword),
        user,
      };
    const challengeToken = this.deps.crypto.randomToken(32);
    await this.deps.repo.createMagicLink({
      id: Id.next(),
      // the person is found by what the link carries; the address is only for reading the table
      email: user.email ?? "",
      purpose: "login",
      tokenHash: this.deps.crypto.sha256Hex(challengeToken),
      payload: {
        userId: user.id,
        stage: "totp",
        deviceFingerprint,
        for: purpose,
        password: typedPassword,
      },
      expiresAt: this.plus({ minutes: 5 }),
      usedAt: null,
    });
    return { kind: "totp_required", challengeToken, userId: user.id };
  }

  /** The code after a password or a link; `purpose` is what that was for, so they get where they were going. */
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
      tokens: await this.issueSession(
        user.id,
        String(link.payload.deviceFingerprint),
        link.payload.password === true,
      ),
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
    return ok({
      secret,
      uri: this.deps.totp.uri(secret, user.email ?? user.name, this.cfg.totpIssuer),
    });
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
    if (!user) return err(wrongPassword());
    const checked = await this.checkPassword(user, password);
    if (!checked.ok) return checked;
    await this.deps.repo.updateSession(sessionId, { stepUpAt: this.now() });
    return ok(undefined);
  }

  isSteppedUp(session: Session): boolean {
    return passwordCountsFor(session.stepUpAt, this.deps.clock.now().epochMilliseconds) > 0;
  }

  /**
   * Ask somebody to the team. A second invitation for the same work takes the place of the first,
   * so one person never holds two links for it.
   */
  async invite(input: {
    orgId: Id;
    email: string;
    grant: Invitation["intendedGrant"];
    invitedBy: Id;
    letter: InvitationLetter;
  }): Promise<Result<{ invitation: Invitation; token: string }>> {
    const email = normaliseEmail(input.email);
    const known = await this.deps.repo.findUserByEmail(email);
    if (known && (await this.heldBy(known.id, input.orgId, input.grant)))
      return err(
        new DomainError("identity.already_member", "This person has this access already", {
          name: known.name,
        }),
      );
    for (const old of await this.deps.repo.openInvitations(input.orgId))
      if (old.email === email && sameAccess(old.intendedGrant, input.grant))
        await this.deps.repo.withdrawInvitation(old.id);
    const token = this.deps.crypto.randomToken(32);
    const invitation: Invitation = {
      id: Id.next(),
      orgId: input.orgId,
      email,
      intendedGrant: input.grant,
      tokenHash: this.deps.crypto.sha256Hex(token),
      locale: input.letter.locale,
      expiresAt: this.plus({ days: this.cfg.invitationTtlDays }),
      acceptedAt: null,
      createdBy: input.invitedBy,
    };
    await this.deps.repo.createInvitation(invitation);
    await this.sendInvitation(invitation, token, input.letter);
    return ok({ invitation, token });
  }

  /** The same invitation again, with a new link for another week; the link sent before stops working. */
  async inviteAgain(
    invitation: Invitation,
    invitedBy: Id,
    letter: InvitationLetter,
  ): Promise<{ token: string }> {
    const token = this.deps.crypto.randomToken(32);
    const link = {
      tokenHash: this.deps.crypto.sha256Hex(token),
      expiresAt: this.plus({ days: this.cfg.invitationTtlDays }),
      createdBy: invitedBy,
    };
    await this.deps.repo.renewInvitation(invitation.id, link);
    await this.sendInvitation({ ...invitation, ...link }, token, letter);
    return { token };
  }

  private async sendInvitation(
    invitation: Invitation,
    token: string,
    letter: InvitationLetter,
  ): Promise<void> {
    await this.deps.mailer.send({
      to: invitation.email,
      template: "invitation",
      locale: letter.locale,
      params: {
        org: letter.orgName,
        token,
        orgId: invitation.orgId,
        until: localTime(Date.parse(invitation.expiresAt), letter.zone).date,
        ...(letter.role ? { role: letter.role } : {}),
        ...(letter.by ? { by: letter.by } : {}),
      },
    });
  }

  /** What a link leads to, for whoever holds it: null once it was used, replaced, withdrawn or ran out. */
  async invitationFor(
    token: string,
  ): Promise<{ invitation: Invitation; user: User | null } | null> {
    const invitation = await this.deps.repo.findInvitationByTokenHash(
      this.deps.crypto.sha256Hex(token),
    );
    if (!invitation || invitation.acceptedAt || invitation.expiresAt <= this.now()) return null;
    return { invitation, user: await this.deps.repo.findUserByEmail(invitation.email) };
  }

  /**
   * Accept as somebody new or as the person who has this address already. The link was sent to that
   * address, so it stands in for the password; like every link it never replaces the second factor.
   */
  async acceptInvitation(
    token: string,
    acceptor: { name: string; password?: string; locale?: string; deviceFingerprint: string },
  ): Promise<Result<{ user: User; grant: GrantRecord; entry: LoginResult }>> {
    const found = await this.invitationFor(token);
    if (!found)
      return err(
        new DomainError("identity.invitation_invalid", "Invitation is invalid or expired"),
      );
    const { invitation } = found;
    let user = found.user;
    // somebody who has an account comes in with the link alone, and so does a cleaner
    let typedPassword = false;
    if (!user) {
      const password = acceptor.password ?? "";
      const byLink = password === "" && signsInByLink(invitation.intendedGrant.roleKey);
      if (!byLink && password.length < MIN_PASSWORD) {
        return err(
          new DomainError(
            "identity.weak_password",
            `Password must be at least ${String(MIN_PASSWORD)} characters`,
          ),
        );
      }
      if (!acceptor.name.trim())
        return err(new DomainError("identity.name_required", "A name is required"));
      user = {
        id: Id.next(),
        email: invitation.email,
        name: acceptor.name.trim(),
        locale: acceptor.locale ?? "en",
        passwordHash: byLink ? null : await this.deps.hasher.hash(password),
        totpSecretSealed: null,
        totpEnabled: false,
        failedLoginCount: 0,
        lockedUntil: null,
        lastLoginAt: this.now(),
      };
      await this.deps.repo.createUser(user);
      typedPassword = !byLink;
    }
    const wanted: GrantRecord = {
      id: Id.next(),
      orgId: invitation.orgId,
      subjectType: "user",
      subjectId: user.id,
      ...invitation.intendedGrant,
      createdBy: invitation.createdBy,
    };
    const held = await this.heldBy(user.id, invitation.orgId, invitation.intendedGrant);
    if (!held) await this.deps.repo.createGrant(wanted);
    await this.deps.repo.markInvitationAccepted(invitation.id, this.now());
    return ok({
      user,
      grant: held ?? wanted,
      entry: await this.enter(user, acceptor.deviceFingerprint, { typedPassword }),
    });
  }

  /** The grant somebody already has for this very access, if any. */
  private async heldBy(
    userId: Id,
    orgId: Id,
    access: Invitation["intendedGrant"],
  ): Promise<GrantRecord | null> {
    const mine = await this.deps.repo.listGrantsForSubject("user", userId);
    return (
      mine.find(
        (g) =>
          g.orgId === orgId &&
          sameAccess(g, access) &&
          (g.expiresAt === null || g.expiresAt > this.now()),
      ) ?? null
    );
  }

  /**
   * Another role for somebody on the team: the old access ends and a new one starts, so the record
   * keeps who could do what and when. Nobody changes their own (RBAC-5), and an organization keeps
   * an owner (RBAC-4).
   */
  async changeRole(
    grant: GrantRecord,
    roleKey: string,
    actorUserId: Id,
  ): Promise<Result<GrantRecord>> {
    if (grant.subjectType === "user" && grant.subjectId === actorUserId)
      return err(new DomainError("identity.own_role", "Nobody changes their own role (RBAC-5)"));
    if (grant.roleKey === roleKey) return ok(grant);
    if (await this.lastOwner(grant)) return err(lastOwnerError());
    if (!worksByLink(roleKey) && (await this.deps.repo.findPersonalLink(grant.subjectId)))
      return err(
        new DomainError(
          "identity.link_role",
          "A link carries the work of a cleaner or a technician and nothing else (RBAC-13)",
        ),
      );
    const next: GrantRecord = {
      ...grant,
      id: Id.next(),
      roleKey,
      customRoleId: null,
      overrides: null,
      createdBy: actorUserId,
    };
    const held = await this.heldBy(grant.subjectId, grant.orgId, next);
    await this.deps.repo.revokeGrant(grant.id, this.now());
    if (!held) await this.deps.repo.createGrant(next);
    return ok(held ?? next);
  }

  private async lastOwner(grant: GrantRecord): Promise<boolean> {
    return (
      grant.roleKey === "org_owner" &&
      (await this.deps.repo.countActiveOrgOwners(grant.orgId, grant.id)) === 0
    );
  }

  /**
   * RBAC-4 and RBAC-5: an organization keeps at least one org_owner; nobody removes their own last
   * grant. A link of somebody's own ends with the last access it opened.
   */
  async revokeGrant(grant: GrantRecord, actorUserId: Id): Promise<Result<void>> {
    if (await this.lastOwner(grant)) return err(lastOwnerError());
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
    if (
      grant.subjectType === "user" &&
      !(await this.deps.repo.listGrantsForSubject("user", grant.subjectId)).some(
        (g) => g.id !== grant.id && g.orgId === grant.orgId,
      )
    )
      await this.deps.repo.endPersonalLink(grant.subjectId);
    return ok(undefined);
  }

  /**
   * Somebody who cleans or repairs and shall not have to sign up for it (RBAC-13): on the team like
   * everybody else, with a link of their own instead of an address and a password. An address the
   * office typed is only where their mails go, so it never opens somebody else's account.
   */
  async addByLink(input: {
    orgId: Id;
    name: string;
    locale: string;
    roleKey: string;
    phone: string | null;
    email: string | null;
    addedBy: Id;
  }): Promise<Result<{ user: User; token: string }>> {
    if (!worksByLink(input.roleKey))
      return err(new DomainError("identity.link_role", "A link cannot carry this role (RBAC-13)"));
    const name = input.name.trim();
    if (!name) return err(new DomainError("identity.name_required", "A name is required"));
    const user: User = {
      ...{ id: Id.next(), email: null, name, locale: input.locale, passwordHash: null },
      ...{ totpSecretSealed: null, totpEnabled: false, failedLoginCount: 0 },
      ...{ lockedUntil: null, lastLoginAt: null },
    };
    await this.deps.repo.createUser(user);
    await this.deps.repo.createGrant({
      ...{ id: Id.next(), orgId: input.orgId, subjectType: "user", subjectId: user.id },
      ...{ roleKey: input.roleKey, customRoleId: null, overrides: null, expiresAt: null },
      ...{ scopeType: "organization", scopeId: input.orgId, createdBy: input.addedBy },
    });
    const { token, ...key } = await this.newKey();
    await this.deps.repo.createPersonalLink({
      ...{ userId: user.id, orgId: input.orgId, ...key },
      ...{ phone: input.phone, email: input.email && normaliseEmail(input.email) },
      createdBy: input.addedBy,
    });
    return ok({ user, token });
  }

  /** What the office wrote down about them, corrected; the link stays the one they have. */
  async changeByLink(
    { userId }: Pick<PersonalLink, "userId">,
    to: { name: string; locale: string; phone: string | null; email: string | null },
  ): Promise<Result<void>> {
    const name = to.name.trim();
    if (!name) return err(new DomainError("identity.name_required", "A name is required"));
    await this.deps.repo.updateUser(userId, { name, locale: to.locale });
    const email = to.email && normaliseEmail(to.email);
    await this.deps.repo.changePersonalLink(userId, { phone: to.phone, email });
    return ok(undefined);
  }

  /** Another link for the same person: the one they had opens nothing from this moment on. */
  async renewLink(link: Pick<PersonalLink, "userId">): Promise<{ token: string }> {
    const { token, ...key } = await this.newKey();
    await this.deps.repo.renewPersonalLink(link.userId, key);
    return { token };
  }

  /** The key of a link, for the office to send the same one again. */
  keyOf(link: Pick<PersonalLink, "tokenSealed">): Promise<string> {
    return this.deps.crypto.open(link.tokenSealed);
  }

  /** The link by mail, from whoever they work for and in their language, to where their mails go. */
  async mailLink(
    link: Pick<PersonalLink, "email">,
    letter: { name: string; locale: string; orgName: string; work: LinkWork; url: string },
  ): Promise<Result<{ email: string }>> {
    if (!link.email)
      return err(new DomainError("identity.no_address", "Nobody wrote down an address of theirs"));
    await this.deps.mailer.send({
      ...{ to: link.email, template: "personal_link", locale: letter.locale },
      params: { name: letter.name, org: letter.orgName, work: letter.work, url: letter.url },
    });
    return ok({ email: link.email });
  }

  /** Letters and digits alone, so that no chat ends the link before it is over. */
  private async newKey(): Promise<{ token: string; tokenHash: string; tokenSealed: string }> {
    let token = "";
    while (token.length < LINK_KEY)
      token += this.deps.crypto.randomToken(32).replace(/[^A-Za-z0-9]/g, "");
    token = token.slice(0, LINK_KEY);
    return {
      token,
      tokenHash: this.deps.crypto.sha256Hex(token),
      tokenSealed: await this.deps.crypto.seal(token),
    };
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
    const address = normaliseEmail(email);
    const user = await this.deps.repo.findUserByEmail(address);
    if (!user) return { token: null };
    const token = this.deps.crypto.randomToken(32);
    await this.deps.repo.createMagicLink({
      id: Id.next(),
      email: address,
      purpose,
      tokenHash: this.deps.crypto.sha256Hex(token),
      payload: { userId: user.id },
      expiresAt: this.plus({ minutes: this.cfg.magicLinkTtlMinutes }),
      usedAt: null,
    });
    await this.deps.mailer.send({
      to: address,
      template: "magic_link",
      locale,
      params: { token, purpose, minutes: String(this.cfg.magicLinkTtlMinutes) },
    });
    return { token };
  }

  /**
   * Consume a sign-in link. A TOTP challenge is stored as a `login` link too, but it is
   * not a sign-in link: it only completes a sign-in that was begun. A link stands in for the
   * password, never for the second factor, so a user with TOTP enabled gets the same
   * challenge a password login gives (spec 02 §2.6).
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
    const entry = await this.enter(user, deviceFingerprint, { typedPassword: false, purpose });
    return ok({ ...entry, purpose });
  }

  /**
   * `typedPassword`: whoever typed their password a moment ago is not asked for it again before the
   * first sensitive action (spec 02 §2.6).
   */
  private async issueSession(
    userId: Id,
    deviceFingerprint: string,
    typedPassword: boolean,
  ): Promise<IssuedTokens> {
    const refreshToken = this.deps.crypto.randomToken(32);
    const expiresAt = this.plus({ days: this.cfg.refreshTtlDays });
    const session: Session = {
      id: Id.next(),
      userId,
      refreshHash: this.deps.crypto.sha256Hex(refreshToken),
      deviceFingerprint,
      expiresAt,
      lastSeenAt: this.now(),
      stepUpAt: typedPassword ? this.now() : null,
      revokedAt: null,
    };
    await this.deps.repo.createSession(session);
    return { sessionId: session.id, refreshToken, refreshExpiresAt: expiresAt };
  }
}

/** Says neither whether the address is known nor which half was wrong. */
const wrongPassword = (): DomainError =>
  new DomainError("identity.invalid_credentials", "Invalid email or password");

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Those who come rarely, and from a phone, need no password: a link by email opens it (spec 02 §2.6). */
const BY_LINK: ReadonlySet<string | null> = new Set(["cleaner", "maintenance_tech", "owner"]);
export const signsInByLink = (roleKey: string | null): boolean => BY_LINK.has(roleKey);

/**
 * What a link of somebody's own may carry (RBAC-13): the work of a phone in a stairwell. Whoever
 * finds the link finds that much and no more, whatever else its person is given one day.
 */
const ON_A_LINK: ReadonlySet<string | null> = new Set(["cleaner", "maintenance_tech"]);
export const worksByLink = (roleKey: string | null): boolean => ON_A_LINK.has(roleKey);

/**
 * Of what somebody may do, the part their link carries: the two roles in the organization that made
 * it, without anything that was added to them there. What was taken away stays away.
 */
export const onTheLink = <
  G extends Pick<GrantRecord, "orgId" | "roleKey" | "customRoleId" | "overrides">,
>(
  grants: readonly G[],
  orgId: Id,
): G[] =>
  grants
    .filter((g) => g.orgId === orgId && g.customRoleId === null && worksByLink(g.roleKey))
    .map((g) => ({ ...g, overrides: g.overrides?.deny ? { deny: g.overrides.deny } : null }));

/** The page behind a link; everything else its person opens is below it. */
export const personalPage = (key: string): string => `/cleaner/${key}`;

type Access = Pick<GrantRecord, "roleKey" | "customRoleId" | "scopeType" | "scopeId">;
const sameAccess = (a: Access, b: Access): boolean =>
  a.roleKey === b.roleKey &&
  a.customRoleId === b.customRoleId &&
  a.scopeType === b.scopeType &&
  a.scopeId === b.scopeId;

const lastOwnerError = () =>
  new DomainError(
    "identity.last_org_owner",
    "An organization must keep at least one owner (RBAC-4)",
  );
