import { createHash, randomBytes } from "node:crypto";
import { FakeClock } from "../shared/clock.js";
import { Id } from "../shared/id.js";
import { AccountService } from "./account.js";
import type { Crypto, IdentityRepository, Mailer, PasswordHasher, TotpVerifier } from "./ports.js";
import { IdentityService } from "./service.js";
import type { GrantRecord, Invitation, MagicLink, Organization, Session, User } from "./types.js";

export class MemoryRepo implements IdentityRepository {
  users = new Map<string, User>();
  orgs = new Map<string, Organization>();
  grants: GrantRecord[] = [];
  invitations: Invitation[] = [];
  sessions = new Map<string, Session>();
  links: MagicLink[] = [];

  async findUserByEmail(email: string) {
    return [...this.users.values()].find((u) => u.email === email) ?? null;
  }
  async findUserById(id: string) {
    return this.users.get(id) ?? null;
  }
  async createUser(u: User) {
    this.users.set(u.id, { ...u });
  }
  async updateUser(id: string, patch: Partial<User>) {
    this.users.set(id, { ...this.users.get(id)!, ...patch });
  }
  async createOrganization(o: Organization) {
    this.orgs.set(o.id, o);
  }
  async isSlugTaken(slug: string) {
    return [...this.orgs.values()].some((o) => o.slug === slug);
  }
  async createGrant(g: GrantRecord) {
    this.grants.push({ ...g });
  }
  async listGrantsForSubject(t: string, id: string) {
    return this.grants.filter(
      (g) => g.subjectType === t && g.subjectId === id && !("revokedAt" in g),
    );
  }
  async revokeGrant(id: string) {
    this.grants = this.grants.filter((g) => g.id !== id);
  }
  async countActiveOrgOwners(orgId: string, excluding?: string) {
    return this.grants.filter(
      (g) => g.orgId === orgId && g.roleKey === "org_owner" && g.id !== excluding,
    ).length;
  }
  async createInvitation(i: Invitation) {
    this.invitations.push({ ...i });
  }
  async findInvitationByTokenHash(h: string) {
    return this.invitations.find((i) => i.tokenHash === h) ?? null;
  }
  async markInvitationAccepted(id: string, at: string) {
    const i = this.invitations.find((x) => x.id === id)!;
    i.acceptedAt = at;
  }
  async createSession(s: Session) {
    this.sessions.set(s.id, { ...s });
  }
  async findSessionByRefreshHash(h: string) {
    return [...this.sessions.values()].find((s) => s.refreshHash === h) ?? null;
  }
  async findSessionByPrevRefreshHash(h: string) {
    return [...this.sessions.values()].find((s) => s.prevRefreshHash === h) ?? null;
  }
  async findSessionById(id: string) {
    return this.sessions.get(id) ?? null;
  }
  async updateSession(id: string, patch: Partial<Session>) {
    this.sessions.set(id, { ...this.sessions.get(id)!, ...patch });
  }
  async revokeAllSessions(userId: string, at: string, except?: string) {
    for (const s of this.sessions.values())
      if (s.userId === userId && s.id !== except && !s.revokedAt) s.revokedAt = at;
  }
  async listSessions(userId: string, now: string) {
    return [...this.sessions.values()].filter(
      (s) => s.userId === userId && !s.revokedAt && s.expiresAt > now,
    );
  }
  async reopenMagicLink(id: string) {
    this.links.find((l) => l.id === id)!.usedAt = null;
  }
  async createMagicLink(l: MagicLink) {
    this.links.push({ ...l });
  }
  async consumeMagicLink(h: string, now: string) {
    const l = this.links.find((x) => x.tokenHash === h);
    if (!l || l.usedAt || l.expiresAt <= now) return null;
    l.usedAt = now;
    return l;
  }
}

const hasher: PasswordHasher = {
  hash: async (p) => `h:${p}`,
  verify: async (h, p) => h === `h:${p}`,
};
const totp: TotpVerifier = {
  generateSecret: () => "SECRET",
  uri: (s, a, i) => `otpauth://totp/${i}:${a}?secret=${s}`,
  verify: (s, code) => s === "SECRET" && code === "123456",
};
const crypto: Crypto = {
  randomToken: (n = 32) => randomBytes(n).toString("hex"),
  sha256Hex: (s) => createHash("sha256").update(s).digest("hex"),
  seal: async (p) => `sealed:${p}`,
  open: async (s) => s.replace("sealed:", ""),
};

/** Both services over the same people, and the mails they send. */
export function setup() {
  const repo = new MemoryRepo();
  const clock = new FakeClock("2026-09-02T10:00:00Z");
  const sent: Parameters<Mailer["send"]>[0][] = [];
  const mailer: Mailer = {
    send: async (m) => {
      sent.push(m);
    },
  };
  const deps = { repo, hasher, totp, crypto, mailer, clock };
  return { repo, clock, sent, svc: new IdentityService(deps), account: new AccountService(deps) };
}

export const signup = {
  orgId: Id.next(),
  email: "Ana@Example.com",
  password: "correct horse battery",
  name: "Ana",
  organization: { name: "Coastal", slug: "coastal", country: "PT", defaultCurrency: "EUR" },
  deviceFingerprint: "dev-1",
};
