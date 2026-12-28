import type { Id } from "../shared/id.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import { Accounts, tooShort } from "./base.js";
import type { Session, User } from "./types.js";

/** How long after opening a link from their mailbox somebody chooses a password without the old one. */
export const FORGOTTEN_MINUTES = 15;

const RECOVERY_CODES = 8;
/** Letters and digits that nobody mixes up on paper: no l and no o, no 0 and no 1. */
const ON_PAPER = "abcdefghijkmnpqrstuvwxyz23456789";

/** "k7qm-2xne-…": sixteen characters, as hard to guess as a key and short enough to type once. */
function recoveryCode(randomHex: string): string {
  const characters = Array.from({ length: 16 }, (_, i) => {
    const byte = Number.parseInt(randomHex.slice(i * 2, i * 2 + 2), 16);
    return ON_PAPER[byte % ON_PAPER.length]!;
  }).join("");
  return characters.replace(/(.{4})(?=.)/g, "$1-");
}

/** What somebody's own page says about their account. */
export interface AccountView {
  name: string;
  email: string;
  /** Whether a new password needs the old one: `never` had one, or came in through a link just now. */
  oldPassword: "asked" | "forgotten" | "never";
  twoStep: boolean;
  recoveryCodesLeft: number;
  devices: Array<{ id: Id; name: string | null; lastSeenAt: string; here: boolean }>;
}

type NoticeKind = "password_changed" | "two_step_on" | "two_step_off" | "recovery_codes";

/**
 * Somebody's own account (spec 02 §2.6a): their name, their password, the second step and the places
 * they are signed in. Every change to how one gets in is told to their mailbox. Pure over ports.
 */
export class AccountService extends Accounts {
  async view(userId: Id, sessionId: Id): Promise<AccountView | null> {
    const user = await this.deps.repo.findUserById(userId);
    if (!user) return null;
    const sessions = await this.deps.repo.listSessions(userId, this.now());
    const here = sessions.find((x) => x.id === sessionId);
    return {
      name: user.name,
      email: user.email,
      oldPassword: this.oldPassword(user, here),
      twoStep: user.totpEnabled,
      recoveryCodesLeft: user.recoveryCodes.length,
      devices: sessions
        .map((x) => ({
          id: x.id,
          name: x.deviceName,
          lastSeenAt: x.lastSeenAt,
          here: x.id === sessionId,
        }))
        .sort((a, b) => Number(b.here) - Number(a.here) || (a.lastSeenAt < b.lastSeenAt ? 1 : -1)),
    };
  }

  private oldPassword(user: User, session: Session | undefined): AccountView["oldPassword"] {
    if (user.passwordHash === null) return "never";
    const opened = session?.openedBy === "link" ? Date.parse(session.openedAt) : null;
    const forgotten =
      opened !== null && Date.parse(this.now()) - opened <= FORGOTTEN_MINUTES * 60_000;
    return forgotten ? "forgotten" : "asked";
  }

  async rename(userId: Id, name: string): Promise<Result<void>> {
    const clean = name.trim();
    if (!clean) return err(new DomainError("identity.name_missing", "A name is required"));
    await this.deps.repo.updateUser(userId, { name: clean });
    return ok(undefined);
  }

  /**
   * A new password, which signs them out everywhere else. The old one is asked for, except where there
   * is none and right after a link from their own mailbox: that is how a forgotten one is replaced.
   */
  async choosePassword(
    userId: Id,
    sessionId: Id,
    input: { old: string; next: string },
  ): Promise<Result<void>> {
    const [user, session] = await this.both(userId, sessionId);
    if (!user || !session) return err(notSignedIn());
    const weak = tooShort(input.next);
    if (weak) return err(weak);
    if (this.oldPassword(user, session) === "asked") {
      const wrong = await this.checkPassword(user, input.old);
      if (wrong) return err(wrong);
    }
    await this.deps.repo.updateUser(userId, {
      passwordHash: await this.deps.hasher.hash(input.next),
      failedLoginCount: 0,
      lockedUntil: null,
    });
    await this.deps.repo.revokeAllSessions(userId, this.now(), sessionId);
    await this.tell(user, "password_changed");
    return ok(undefined);
  }

  /**
   * The key for an authenticator app, for whoever knows the password: at an open computer somebody else
   * would shut the holder out with their own phone. Signing in asks for a code only once one from the
   * app has come back.
   */
  async beginTwoStep(
    userId: Id,
    sessionId: Id,
    password: string,
  ): Promise<Result<{ secret: string; uri: string }>> {
    const [user, session] = await this.both(userId, sessionId);
    if (!user || !session) return err(notSignedIn());
    if (user.totpEnabled)
      return err(new DomainError("identity.two_step_on", "Two-step sign-in is on already"));
    if (this.oldPassword(user, session) === "asked") {
      const wrong = await this.checkPassword(user, password);
      if (wrong) return err(wrong);
    }
    const secret = this.deps.totp.generateSecret();
    await this.deps.repo.updateUser(userId, {
      totpSecretSealed: await this.deps.crypto.seal(secret),
    });
    return ok({ secret, uri: this.deps.totp.uri(secret, user.email, this.cfg.totpIssuer) });
  }

  /** The first code from the app switches the second step on; the recovery codes are shown this once. */
  async confirmTwoStep(userId: Id, code: string): Promise<Result<{ codes: string[] }>> {
    const user = await this.deps.repo.findUserById(userId);
    if (!user?.totpSecretSealed || user.totpEnabled)
      return err(new DomainError("identity.totp_not_started", "Enrolment not started"));
    if (!(await this.fromTheApp(user, code.replace(/\D/g, "")))) return err(wrongCode());
    await this.deps.repo.updateUser(userId, { totpEnabled: true });
    const codes = await this.freshCodes(userId);
    await this.tell(user, "two_step_on");
    return ok({ codes });
  }

  /** New recovery codes; the old ones stop working. */
  async renewRecoveryCodes(userId: Id, code: string): Promise<Result<{ codes: string[] }>> {
    const user = await this.proven(userId, code);
    if (!user.ok) return user;
    const codes = await this.freshCodes(userId);
    await this.tell(user.value, "recovery_codes");
    return ok({ codes });
  }

  async switchOffTwoStep(userId: Id, code: string): Promise<Result<void>> {
    const user = await this.proven(userId, code);
    if (!user.ok) return user;
    await this.deps.repo.updateUser(userId, {
      totpEnabled: false,
      totpSecretSealed: null,
      recoveryCodes: [],
    });
    await this.tell(user.value, "two_step_off");
    return ok(undefined);
  }

  /** Ends one of their sessions, never somebody else's. */
  async signOutDevice(userId: Id, sessionId: Id): Promise<Session | null> {
    const session = await this.deps.repo.findSessionById(sessionId);
    if (session?.userId !== userId) return null;
    await this.deps.repo.updateSession(sessionId, { revokedAt: this.now() });
    return session;
  }

  async signOutElsewhere(userId: Id, sessionId: Id): Promise<void> {
    await this.deps.repo.revokeAllSessions(userId, this.now(), sessionId);
  }

  private async both(userId: Id, sessionId: Id): Promise<[User | null, Session | null]> {
    const user = await this.deps.repo.findUserById(userId);
    const session = await this.deps.repo.findSessionById(sessionId);
    return [user, session?.userId === userId && !session.revokedAt ? session : null];
  }

  /** Somebody else at an open computer has no code: what protects the account is not changed without one. */
  private async proven(userId: Id, code: string): Promise<Result<User>> {
    const user = await this.deps.repo.findUserById(userId);
    if (!user?.totpEnabled)
      return err(new DomainError("identity.totp_not_started", "Two-step sign-in is off"));
    const wrong = await this.checkCode(user, code);
    return wrong ? err(wrong) : ok(user);
  }

  private async freshCodes(userId: Id): Promise<string[]> {
    const { crypto, repo } = this.deps;
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      recoveryCode(crypto.sha256Hex(crypto.randomToken(32))),
    );
    await repo.updateUser(userId, {
      recoveryCodes: codes.map((c) => crypto.sha256Hex(c.replace(/-/g, ""))),
    });
    return codes;
  }

  private async tell(user: User, kind: NoticeKind): Promise<void> {
    await this.deps.mailer.send({
      to: user.email,
      template: "account_notice",
      locale: user.locale,
      params: { kind },
    });
  }
}

const notSignedIn = () => new DomainError("identity.session_invalid", "Session expired");
const wrongCode = () => new DomainError("identity.totp_invalid", "Invalid code");
