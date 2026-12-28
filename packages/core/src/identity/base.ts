import type { Clock } from "../shared/clock.js";
import { DomainError } from "../shared/result.js";
import type { Crypto, IdentityRepository, Mailer, PasswordHasher, TotpVerifier } from "./ports.js";
import type { User } from "./types.js";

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
  /** What the entry in an authenticator app is called. */
  totpIssuer: string;
}

const DEFAULTS: IdentityConfig = {
  refreshTtlDays: 30,
  invitationTtlDays: 7,
  magicLinkTtlMinutes: 15,
  maxFailedLogins: 5,
  lockoutBaseMinutes: 15,
  totpIssuer: "OTAbridge",
};

const MIN_PASSWORD = 12;

/** A password nobody should choose, said once for everywhere one is chosen. */
export function tooShort(password: string | undefined): DomainError | null {
  return (password?.length ?? 0) < MIN_PASSWORD
    ? new DomainError(
        "identity.weak_password",
        `Password must be at least ${String(MIN_PASSWORD)} characters`,
      )
    : null;
}

const locked = (until: string) =>
  new DomainError("identity.locked", "Account temporarily locked", { until });

/** What signing in and looking after one's own account have in common. */
export abstract class Accounts {
  protected readonly cfg: IdentityConfig;

  constructor(protected readonly deps: IdentityDeps) {
    this.cfg = { ...DEFAULTS, ...deps.config };
  }

  protected now(): string {
    return this.deps.clock.now().toString();
  }

  protected plus(duration: { days?: number; minutes?: number }): string {
    const ms = (duration.days ?? 0) * 86_400_000 + (duration.minutes ?? 0) * 60_000;
    return this.deps.clock.now().add({ milliseconds: ms }).toString();
  }

  /**
   * The password somebody typed. From the fifth wrong one on, passwords are refused for a while, each
   * time for twice as long; a link to their own mailbox still lets them in.
   */
  protected async checkPassword(user: User, password: string): Promise<DomainError | null> {
    if (user.lockedUntil && user.lockedUntil > this.now()) return locked(user.lockedUntil);
    if (await this.rightPassword(user, password)) return null;
    const until = this.closedAfter(user.failedLoginCount + 1);
    await this.deps.repo.updateUser(user.id, {
      failedLoginCount: user.failedLoginCount + 1,
      ...(until ? { lockedUntil: until } : {}),
    });
    return new DomainError("identity.invalid_credentials", "Invalid email or password");
  }

  protected async rightPassword(user: User, password: string): Promise<boolean> {
    return user.passwordHash !== null && this.deps.hasher.verify(user.passwordHash, password);
  }

  /**
   * The second step: the six digits an app shows now, or one of the recovery codes, which is used up
   * with it. Wrong ones are counted apart from passwords and until a right one comes, so that knowing
   * the password buys nobody new guesses, and a stranger who does not know it closes nothing here.
   */
  protected async checkCode(user: User, code: string): Promise<DomainError | null> {
    if (user.codesLockedUntil && user.codesLockedUntil > this.now())
      return locked(user.codesLockedUntil);
    const typed = code.toLowerCase().replace(/[^a-z0-9]/g, "");
    const digits = /^\d{6}$/.test(typed);
    const hash = this.deps.crypto.sha256Hex(typed);
    if (digits ? await this.fromTheApp(user, typed) : user.recoveryCodes.includes(hash)) {
      await this.deps.repo.updateUser(user.id, {
        recoveryCodes: user.recoveryCodes.filter((h) => h !== hash),
        failedCodeCount: 0,
        codesLockedUntil: null,
      });
      return null;
    }
    const until = this.closedAfter(user.failedCodeCount + 1);
    await this.deps.repo.updateUser(user.id, {
      failedCodeCount: user.failedCodeCount + 1,
      ...(until ? { codesLockedUntil: until } : {}),
    });
    return new DomainError("identity.totp_invalid", "Invalid code");
  }

  private closedAfter(failed: number): string | null {
    const over = failed - this.cfg.maxFailedLogins;
    return over < 0 ? null : this.plus({ minutes: this.cfg.lockoutBaseMinutes * 2 ** over });
  }

  protected async fromTheApp(user: User, digits: string): Promise<boolean> {
    if (!user.totpSecretSealed) return false;
    const secret = await this.deps.crypto.open(user.totpSecretSealed);
    return this.deps.totp.verify(secret, digits, this.deps.clock.now().epochMilliseconds / 1000);
  }
}
