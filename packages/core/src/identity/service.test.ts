import { describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { FakeClock } from "../shared/clock.js";
import { Id } from "../shared/id.js";
import { IdentityService, onTheLink, personalPage } from "./service.js";
import type { Crypto, IdentityRepository, Mailer, PasswordHasher, TotpVerifier } from "./ports.js";
import type {
  GrantRecord,
  Invitation,
  MagicLink,
  Organization,
  PersonalLink,
  Session,
  User,
} from "./types.js";

class MemoryRepo implements IdentityRepository {
  users = new Map<string, User>();
  orgs = new Map<string, Organization>();
  grants: GrantRecord[] = [];
  invitations: Invitation[] = [];
  sessions = new Map<string, Session>();
  links: MagicLink[] = [];
  personal = new Map<string, PersonalLink>();

  async createPersonalLink(l: PersonalLink) {
    this.personal.set(l.userId, { ...l });
  }
  async findPersonalLink(userId: string) {
    return this.personal.get(userId) ?? null;
  }
  async renewPersonalLink(userId: string, key: Partial<PersonalLink>) {
    this.personal.set(userId, { ...this.personal.get(userId)!, ...key });
  }
  async changePersonalLink(userId: string, to: Partial<PersonalLink>) {
    this.personal.set(userId, { ...this.personal.get(userId)!, ...to });
  }
  async endPersonalLink(userId: string) {
    this.personal.delete(userId);
  }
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
  async openInvitations(orgId: string) {
    return this.invitations.filter((i) => i.orgId === orgId && !i.acceptedAt).reverse();
  }
  async renewInvitation(id: string, link: Partial<Invitation>) {
    Object.assign(
      this.invitations.find((x) => x.id === id)!,
      link,
    );
  }
  async withdrawInvitation(id: string) {
    this.invitations = this.invitations.filter((x) => x.id !== id);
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
  async revokeAllSessions(userId: string, at: string) {
    for (const s of this.sessions.values()) if (s.userId === userId) s.revokedAt = at;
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
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `sealed:${p}`,
  open: async (s) => s.replace("sealed:", ""),
};
const sent: { to: string; template: string; params: Record<string, string> }[] = [];
const mailer: Mailer = {
  send: async (m) => {
    sent.push(m);
  },
};

function setup() {
  const repo = new MemoryRepo();
  const clock = new FakeClock("2026-09-02T10:00:00Z");
  const svc = new IdentityService({ repo, hasher, totp, crypto, mailer, clock });
  return { repo, clock, svc };
}

const as = (roleKey: string, orgId: Id) => ({
  roleKey,
  customRoleId: null,
  scopeType: "organization" as const,
  scopeId: orgId,
  overrides: null,
  expiresAt: null,
});

const signup = {
  orgId: Id.next(),
  email: "Ana@Example.com",
  password: "correct horse battery",
  name: "Ana",
  organization: { name: "Coastal", slug: "coastal", country: "PT", defaultCurrency: "EUR" },
  deviceFingerprint: "dev-1",
};

describe("IdentityService", () => {
  it("signs up a user with an org_owner grant on a new organization", async () => {
    const { repo, svc } = setup();
    const r = await svc.signUp(signup);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.user.email).toBe("ana@example.com");
    expect(repo.grants).toHaveLength(1);
    expect(repo.grants[0]).toMatchObject({
      roleKey: "org_owner",
      scopeType: "organization",
      scopeId: r.value.organization.id,
    });
    expect((await svc.signUp(signup)).ok).toBe(false);
    expect((await svc.signUp({ ...signup, email: "x@y.z", password: "short" })).ok).toBe(false);
  });

  it("locks the account after repeated failures with exponential backoff", async () => {
    const { repo, svc, clock } = setup();
    await svc.signUp(signup);
    for (let i = 0; i < 5; i++)
      expect((await svc.login(signup.email, "wrong", "dev-1")).ok).toBe(false);
    const user = await repo.findUserByEmail("ana@example.com");
    expect(user?.lockedUntil).toBe("2026-09-02T10:15:00Z");
    const locked = await svc.login(signup.email, signup.password, "dev-1");
    expect(locked.ok).toBe(false);
    clock.advance({ minutes: 16 });
    const okLogin = await svc.login(signup.email, signup.password, "dev-1");
    expect(okLogin.ok && okLogin.value.kind).toBe("session");
  });

  it("wrong passwords count wherever they are typed: a stolen session cannot try them all", async () => {
    const { svc, clock } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const session = su.value.tokens.sessionId;
    for (let i = 0; i < 4; i++) await svc.stepUp(session, "wrong");
    // the right one before the last try starts the count again
    expect((await svc.stepUp(session, signup.password)).ok).toBe(true);
    for (let i = 0; i < 5; i++) await svc.stepUp(session, "wrong");
    const locked = await svc.stepUp(session, signup.password);
    expect(!locked.ok && locked.error.code).toBe("identity.locked");
    expect((await svc.login(signup.email, signup.password, "dev-1")).ok).toBe(false);
    clock.advance({ minutes: 16 });
    expect((await svc.stepUp(session, signup.password)).ok).toBe(true);
  });

  it("requires TOTP once enrolled and completes with a valid code", async () => {
    const { svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const enrol = await svc.beginTotpEnrolment(su.value.user.id);
    expect(enrol.ok && enrol.value.uri).toContain("otpauth://");
    expect((await svc.confirmTotpEnrolment(su.value.user.id, "000000")).ok).toBe(false);
    expect((await svc.confirmTotpEnrolment(su.value.user.id, "123456")).ok).toBe(true);
    const login = await svc.login(signup.email, signup.password, "dev-2");
    if (!login.ok || login.value.kind !== "totp_required")
      throw new Error("expected totp challenge");
    expect((await svc.completeTotpLogin(login.value.challengeToken, "999999")).ok).toBe(false);
    const done = await svc.completeTotpLogin(login.value.challengeToken, "123456");
    expect(done.ok).toBe(false); // challenge consumed by the failed attempt
    const login2 = await svc.login(signup.email, signup.password, "dev-2");
    if (!login2.ok || login2.value.kind !== "totp_required") throw new Error();
    expect((await svc.completeTotpLogin(login2.value.challengeToken, "123456")).ok).toBe(true);
  });

  it("does not ask again for a password typed a moment ago, and never takes a link by email for one", async () => {
    const { repo, svc, clock } = setup();
    const fresh = async (sessionId: Id) =>
      svc.isSteppedUp((await repo.findSessionById(sessionId))!);
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    expect(await fresh(su.value.tokens.sessionId)).toBe(true);
    clock.advance({ minutes: 5 });
    expect(await fresh(su.value.tokens.sessionId)).toBe(false);
    expect((await svc.stepUp(su.value.tokens.sessionId, "wrong")).ok).toBe(false);
    expect(await fresh(su.value.tokens.sessionId)).toBe(false);
    expect((await svc.stepUp(su.value.tokens.sessionId, signup.password)).ok).toBe(true);
    expect(await fresh(su.value.tokens.sessionId)).toBe(true);

    const login = await svc.login(signup.email, signup.password, "dev-1");
    if (!login.ok || login.value.kind !== "session") throw new Error();
    expect(await fresh(login.value.tokens.sessionId)).toBe(true);
    const { token } = await svc.requestMagicLink(signup.email, "login", "en");
    const link = await svc.consumeMagicLink(token!, "dev-1");
    if (!link.ok || link.value.kind !== "session") throw new Error();
    expect(await fresh(link.value.tokens.sessionId)).toBe(false);

    // the code of a second factor ends whichever of the two began it
    await svc.beginTotpEnrolment(su.value.user.id);
    await svc.confirmTotpEnrolment(su.value.user.id, "123456");
    const typed = await svc.login(signup.email, signup.password, "dev-1");
    const { token: again } = await svc.requestMagicLink(signup.email, "login", "en");
    const linked = await svc.consumeMagicLink(again!, "dev-1");
    for (const [r, expected] of [
      [typed, true],
      [linked, false],
    ] as const) {
      if (!r.ok || r.value.kind !== "totp_required") throw new Error();
      const done = await svc.completeTotpLogin(r.value.challengeToken, "123456");
      expect(done.ok && (await fresh(done.value.tokens.sessionId))).toBe(expected);
    }
  });

  it("somebody who joins with a password of their own is not asked for it again, a cleaner without one is", async () => {
    const { repo, svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const orgId = su.value.organization.id;
    const join = async (email: string, role: string, password?: string) => {
      const inv = await svc.invite({
        orgId,
        email,
        invitedBy: su.value.user.id,
        letter: { locale: "en", orgName: "Coastal", zone: "UTC" },
        grant: as(role, orgId),
      });
      if (!inv.ok) throw new Error(inv.error.code);
      const joined = await svc.acceptInvitation(inv.value.token, {
        name: "Bea",
        deviceFingerprint: "d",
        ...(password ? { password } : {}),
      });
      if (!joined.ok || joined.value.entry.kind !== "session") throw new Error();
      return svc.isSteppedUp((await repo.findSessionById(joined.value.entry.tokens.sessionId))!);
    };
    expect(await join("bea@example.com", "property_manager", "a strong password!")).toBe(true);
    // an account that is there already comes in with the link alone
    expect(await join("bea@example.com", "finance")).toBe(false);
    expect(await join("rosa@example.com", "cleaner")).toBe(false);
  });

  it("rotates refresh tokens, lets the previous one through for a minute, and revokes on device mismatch", async () => {
    const { svc, clock } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const first = su.value.tokens.refreshToken;
    const r1 = await svc.refresh(first, "dev-1");
    if (!r1.ok || !r1.value.refreshToken) throw new Error("expected a rotated token");
    // a second tab refreshing with the same token a moment later keeps the session, without rotating again
    const raced = await svc.refresh(first, "dev-1");
    expect(raced.ok && raced.value.refreshToken).toBe(null);
    const current = r1.value.refreshToken;
    // the new token, used within the same minute (parallel prefetches), does not rotate again
    const burst = await svc.refresh(current, "dev-1");
    expect(burst.ok && burst.value.refreshToken).toBe(null);
    expect((await svc.refresh(first, "other-device")).ok).toBe(false);
    clock.advance({ seconds: 61 });
    expect((await svc.refresh(first, "dev-1")).ok).toBe(false); // old token dead after the grace window
    expect((await svc.refresh(current, "other-device")).ok).toBe(false);
    expect((await svc.refresh(current, "dev-1")).ok).toBe(false); // revoked by mismatch
  });

  it("invites a colleague and creates the intended grant on acceptance", async () => {
    const { repo, svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const orgId = su.value.organization.id;
    const inv = await svc.invite({
      orgId,
      email: "bob@example.com",
      invitedBy: su.value.user.id,
      letter: {
        locale: "en",
        orgName: "Coastal",
        role: "Property manager",
        by: "Ana",
        zone: "Pacific/Pago_Pago",
      },
      grant: as("property_manager", orgId),
    });
    if (!inv.ok) throw new Error();
    expect(sent.at(-1)).toMatchObject({
      to: "bob@example.com",
      template: "invitation",
      // a week from now is still the day before where the team is
      params: { org: "Coastal", role: "Property manager", by: "Ana", until: "2026-09-08" },
    });
    expect(
      (
        await svc.acceptInvitation(inv.value.token, {
          name: "Bob",
          password: "short",
          deviceFingerprint: "d",
        })
      ).ok,
    ).toBe(false);
    const acc = await svc.acceptInvitation(inv.value.token, {
      name: "Bob",
      password: "a strong password!",
      deviceFingerprint: "d",
    });
    expect(acc.ok).toBe(true);
    expect(
      repo.grants.find((g) => g.subjectId === (acc.ok ? acc.value.user.id : "")),
    ).toMatchObject({ roleKey: "property_manager" });
    expect(
      (await svc.acceptInvitation(inv.value.token, { name: "Bob", deviceFingerprint: "d" })).ok,
    ).toBe(false);
  });

  /** An organization with its owner, and a way to ask people to it. */
  async function team() {
    const all = setup();
    const su = await all.svc.signUp(signup);
    if (!su.ok) throw new Error();
    const orgId = su.value.organization.id;
    const ask = (email: string, role: string) =>
      all.svc.invite({
        orgId,
        email,
        invitedBy: su.value.user.id,
        letter: { locale: "en", orgName: "Coastal", zone: "Europe/Lisbon" },
        grant: as(role, orgId),
      });
    const join = async (email: string, role: string, password?: string) => {
      const inv = await ask(email, role);
      if (!inv.ok) throw new Error(inv.error.code);
      const acc = await all.svc.acceptInvitation(inv.value.token, {
        name: "Somebody",
        ...(password ? { password } : {}),
        deviceFingerprint: "d",
      });
      if (!acc.ok) throw new Error(acc.error.code);
      return acc.value;
    };
    return { ...all, orgId, owner: su.value.user, ask, join };
  }

  it("lets a cleaner start without a password and everybody else choose one", async () => {
    const { svc, ask } = await team();
    for (const role of ["cleaner", "maintenance_tech"]) {
      const inv = await ask(`${role}@example.com`, role);
      if (!inv.ok) throw new Error();
      const acc = await svc.acceptInvitation(inv.value.token, {
        name: " Inês ",
        locale: "fr",
        deviceFingerprint: "d",
      });
      if (!acc.ok) throw new Error(acc.error.code);
      expect(acc.value.user).toMatchObject({ name: "Inês", locale: "fr", passwordHash: null });
      expect(acc.value.entry.kind).toBe("session");
    }
    const viewer = await ask("viewer@example.com", "viewer");
    if (!viewer.ok) throw new Error();
    const refused = await svc.acceptInvitation(viewer.value.token, {
      name: "Vic",
      deviceFingerprint: "d",
    });
    expect(!refused.ok && refused.error.code).toBe("identity.weak_password");
    // a password that is there is still held to the rule
    const weak = await ask("another@example.com", "cleaner");
    if (!weak.ok) throw new Error();
    const short = await svc.acceptInvitation(weak.value.token, {
      name: "Ana",
      password: "short",
      deviceFingerprint: "d",
    });
    expect(!short.ok && short.error.code).toBe("identity.weak_password");
    const nameless = await svc.acceptInvitation(weak.value.token, {
      name: " ",
      deviceFingerprint: "d",
    });
    expect(!nameless.ok && nameless.error.code).toBe("identity.name_required");
  });

  it("never lets an invitation get around the second factor", async () => {
    const { svc, owner, orgId } = await team();
    await svc.beginTotpEnrolment(owner.id);
    await svc.confirmTotpEnrolment(owner.id, "123456");
    // another company asks the same address: its link opens nothing but the question for the code
    const elsewhere = await svc.invite({
      orgId: Id.next(),
      email: owner.email!,
      invitedBy: Id.next(),
      letter: { locale: "en", orgName: "Elsewhere", zone: "Europe/Lisbon" },
      grant: as("viewer", orgId),
    });
    if (!elsewhere.ok) throw new Error();
    const acc = await svc.acceptInvitation(elsewhere.value.token, {
      name: "",
      deviceFingerprint: "d",
    });
    if (!acc.ok || acc.value.entry.kind !== "totp_required") throw new Error("expected the code");
    expect((await svc.completeTotpLogin(acc.value.entry.challengeToken, "123456")).ok).toBe(true);
  });

  it("keeps one link per person and role: asked again or withdrawn, the old one is dead", async () => {
    const { svc, repo, ask, owner } = await team();
    const first = await ask("bob@example.com", "viewer");
    const other = await ask("bob@example.com", "finance");
    const second = await ask("Bob@Example.com", "viewer");
    if (!first.ok || !second.ok || !other.ok) throw new Error();
    expect(await svc.invitationFor(first.value.token)).toBeNull();
    expect(await svc.invitationFor(other.value.token)).not.toBeNull();
    expect((await svc.invitationFor(second.value.token))?.user).toBeNull();

    const { locale } = second.value.invitation;
    const letter = { locale, orgName: "Coastal", zone: "Europe/Lisbon" };
    const { token } = await svc.inviteAgain(second.value.invitation, owner.id, letter);
    expect(await svc.invitationFor(second.value.token)).toBeNull();
    expect(await svc.invitationFor(token)).not.toBeNull();

    await repo.withdrawInvitation(second.value.invitation.id);
    const late = await svc.acceptInvitation(token, { name: "Bob", deviceFingerprint: "d" });
    expect(!late.ok && late.error.code).toBe("identity.invitation_invalid");
  });

  it("sends an invitation that ran out again, for another week", async () => {
    const { svc, clock, ask, owner } = await team();
    const inv = await ask("bob@example.com", "cleaner");
    if (!inv.ok) throw new Error();
    clock.advance({ hours: 24 * 8 });
    expect(await svc.invitationFor(inv.value.token)).toBeNull();
    const letter = { locale: "en", orgName: "Coastal", zone: "Europe/Lisbon" };
    const { token } = await svc.inviteAgain(inv.value.invitation, owner.id, letter);
    expect((await svc.invitationFor(token))?.invitation.expiresAt).toBe("2026-09-17T10:00:00Z");
  });

  it("does not invite somebody to what they have already", async () => {
    const { ask, join, repo, orgId } = await team();
    const joined = await join("bob@example.com", "viewer", "a strong password!");
    const again = await ask("bob@example.com", "viewer");
    expect(!again.ok && again.error.code).toBe("identity.already_member");
    expect(!again.ok && again.error.details).toEqual({ name: "Somebody" });
    // another kind of work is another matter
    await join("bob@example.com", "finance");
    const mine = repo.grants.filter((g) => g.subjectId === joined.user.id && g.orgId === orgId);
    expect(mine.map((g) => g.roleKey)).toEqual(["viewer", "finance"]);
  });

  it("gives another role by ending the old access and starting a new one", async () => {
    const { svc, repo, join, owner } = await team();
    const { grant, user } = await join("bob@example.com", "viewer", "a strong password!");
    const r = await svc.changeRole(grant, "ops_coordinator", owner.id);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.id).not.toBe(grant.id);
    expect(r.value.createdBy).toBe(owner.id);
    const mine = await repo.listGrantsForSubject("user", user.id);
    expect(mine.map((g) => g.roleKey)).toEqual(["ops_coordinator"]);

    // twice the same is once, and a role they have through another grant is not given twice
    expect((await svc.changeRole(r.value, "ops_coordinator", owner.id)).ok).toBe(true);
    const second = await join("bob@example.com", "viewer");
    await svc.changeRole(second.grant, "ops_coordinator", owner.id);
    expect(await repo.listGrantsForSubject("user", user.id)).toHaveLength(1);
  });

  describe("somebody who works with a link of their own (RBAC-13)", () => {
    const maria = {
      ...{ name: " Maria ", locale: "pt", roleKey: "cleaner" },
      ...{ phone: "351912345678", email: "Ana@Example.com" },
    };
    const team = async () => {
      const s = setup();
      const su = await s.svc.signUp({ ...signup, orgId: Id.next() });
      if (!su.ok) throw new Error();
      const [orgId, boss] = [su.value.organization.id, su.value.user.id];
      const added = await s.svc.addByLink({ ...maria, orgId, addedBy: boss });
      if (!added.ok) throw new Error();
      return { ...s, ...added.value, orgId, boss };
    };

    it("is on the team without an address or a password, and the link stands sealed", async () => {
      const { repo, user, token, orgId, boss } = await team();
      expect(user).toMatchObject({ name: "Maria", locale: "pt", email: null, passwordHash: null });
      expect(await repo.listGrantsForSubject("user", user.id)).toMatchObject([
        { roleKey: "cleaner", scopeType: "organization", scopeId: orgId, createdBy: boss },
      ]);
      expect(token).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(repo.personal.get(user.id)).toEqual({
        ...{ userId: user.id, orgId, createdBy: boss, phone: "351912345678" },
        ...{ tokenHash: crypto.sha256Hex(token), tokenSealed: `sealed:${token}` },
        email: "ana@example.com",
      });
    });

    it("an address the office typed opens nothing: it may be somebody else's", async () => {
      const { svc, repo, user, boss } = await team();
      const { token } = await svc.requestMagicLink("ana@example.com", "login", "en");
      const entry = await svc.consumeMagicLink(token!, "dev-1");
      expect(entry.ok && entry.value.kind === "session" && entry.value.user.id).toBe(boss);
      expect(await repo.findUserByEmail("ana@example.com")).not.toMatchObject({ id: user.id });
    });

    it("carries the work of a cleaner or a technician and nothing else", async () => {
      const { svc, repo, user, orgId, boss } = await team();
      const more = await svc.addByLink({ ...maria, roleKey: "viewer", orgId, addedBy: boss });
      expect(!more.ok && more.error.code).toBe("identity.link_role");
      expect(repo.users.size).toBe(2);
      const [grant] = await repo.listGrantsForSubject("user", user.id);
      const up = await svc.changeRole(grant!, "org_admin", boss);
      expect(!up.ok && up.error.code).toBe("identity.link_role");
      const across = await svc.changeRole(grant!, "maintenance_tech", boss);
      expect(across.ok && across.value.roleKey).toBe("maintenance_tech");
    });

    it("opens that much and no more, whatever else its person is given one day", () => {
      const org = Id.next();
      const plain = { orgId: org, customRoleId: null, overrides: null };
      const cleans = { ...plain, roleKey: "cleaner" };
      expect(
        onTheLink(
          [
            cleans,
            { ...plain, roleKey: "org_admin" },
            { ...plain, roleKey: "cleaner", orgId: Id.next() },
            { ...plain, roleKey: null, customRoleId: Id.next() },
            { ...cleans, overrides: { allow: ["guest:read"], deny: ["maintenance:create"] } },
          ],
          org,
        ),
      ).toEqual([cleans, { ...cleans, overrides: { deny: ["maintenance:create"] } }]);
    });

    it("needs a name", async () => {
      const { svc, orgId, boss } = await team();
      const nobody = await svc.addByLink({ ...maria, name: "  ", orgId, addedBy: boss });
      expect(!nobody.ok && nobody.error.code).toBe("identity.name_required");
    });

    it("goes by mail to where their mails go, in their language, and stays the same", async () => {
      const { svc, repo, user, token } = await team();
      const to = { name: "Maria Reis", locale: "es", phone: null, email: "Maria@Example.com " };
      expect((await svc.changeByLink({ userId: user.id }, to)).ok).toBe(true);
      expect(repo.users.get(user.id)).toMatchObject({
        name: "Maria Reis",
        locale: "es",
        email: null,
      });
      const link = repo.personal.get(user.id)!;
      expect(link).toMatchObject({ phone: null, email: "maria@example.com" });
      const key = await svc.keyOf(link);
      expect(key).toBe(token);
      const letter = {
        name: "Maria Reis",
        locale: "es",
        orgName: "Coastal",
        work: "cleans" as const,
      };
      const url = `https://app.example.com${personalPage(key)}`;
      expect((await svc.mailLink(link, { ...letter, url })).ok).toBe(true);
      expect(sent.at(-1)).toEqual({
        ...{ to: "maria@example.com", template: "personal_link", locale: "es" },
        params: { name: "Maria Reis", org: "Coastal", work: "cleans", url },
      });
      const nowhere = await svc.mailLink({ email: null }, { ...letter, url });
      expect(!nowhere.ok && nowhere.error.code).toBe("identity.no_address");
      const nobody = await svc.changeByLink({ userId: user.id }, { ...to, name: " " });
      expect(!nobody.ok && nobody.error.code).toBe("identity.name_required");
    });

    it("another link ends the one before, and leaving the team ends the last", async () => {
      const { svc, repo, user, token, boss } = await team();
      const { token: next } = await svc.renewLink({ userId: user.id });
      expect(next).not.toBe(token);
      expect(repo.personal.get(user.id)).toMatchObject({
        ...{ tokenHash: crypto.sha256Hex(next), tokenSealed: `sealed:${next}` },
        phone: "351912345678",
      });
      const [grant] = await repo.listGrantsForSubject("user", user.id);
      expect((await svc.revokeGrant(grant!, boss)).ok).toBe(true);
      expect(repo.personal.size).toBe(0);
    });
  });

  it("lets nobody change their own role, nor the last owner's (RBAC-4, RBAC-5)", async () => {
    const { svc, repo, join, owner } = await team();
    const ownerGrant = repo.grants[0]!;
    const own = await svc.changeRole(ownerGrant, "viewer", owner.id);
    expect(!own.ok && own.error.code).toBe("identity.own_role");
    const admin = await join("bob@example.com", "org_admin", "a strong password!");
    const last = await svc.changeRole(ownerGrant, "viewer", admin.user.id);
    expect(!last.ok && last.error.code).toBe("identity.last_org_owner");
    const { grant } = await join("eve@example.com", "org_owner", "a strong password!");
    expect((await svc.changeRole(grant, "viewer", owner.id)).ok).toBe(true);
  });

  it("protects the last org_owner and a subject's own last grant (RBAC-4, RBAC-5)", async () => {
    const { repo, svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const ownerGrant = repo.grants[0]!;
    const r = await svc.revokeGrant(ownerGrant, su.value.user.id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("identity.last_org_owner");
    const other: GrantRecord = { ...ownerGrant, id: Id.next(), subjectId: Id.next() };
    await repo.createGrant(other);
    const r2 = await svc.revokeGrant(ownerGrant, su.value.user.id);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error.code).toBe("identity.self_lockout");
    expect((await svc.revokeGrant(other, su.value.user.id)).ok).toBe(true);
  });

  it("magic links are single-use and expire", async () => {
    const { svc, clock } = setup();
    await svc.signUp(signup);
    expect((await svc.requestMagicLink("nobody@example.com", "login", "en")).token).toBeNull();
    const { token } = await svc.requestMagicLink(signup.email, "login", "en");
    expect((await svc.consumeMagicLink(token!, "dev-3")).ok).toBe(true);
    expect((await svc.consumeMagicLink(token!, "dev-3")).ok).toBe(false);
    const { token: t2 } = await svc.requestMagicLink(signup.email, "login", "en");
    clock.advance({ minutes: 16 });
    expect((await svc.consumeMagicLink(t2!, "dev-3")).ok).toBe(false);
  });

  it("a console sign-in link replaces the password, never the second factor", async () => {
    const { svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    await svc.beginTotpEnrolment(su.value.user.id);
    await svc.confirmTotpEnrolment(su.value.user.id, "123456");
    // a TOTP challenge is not a sign-in link
    const login = await svc.login(signup.email, signup.password, "dev-4");
    if (!login.ok || login.value.kind !== "totp_required") throw new Error();
    expect((await svc.consumeMagicLink(login.value.challengeToken, "dev-4")).ok).toBe(false);
    // the link leads to the same challenge a password login gives
    const { token } = await svc.requestMagicLink(signup.email, "login", "en");
    const r = await svc.consumeMagicLink(token!, "dev-4");
    if (!r.ok || r.value.kind !== "totp_required") throw new Error("expected totp challenge");
    expect(r.value.purpose).toBe("login");
    expect((await svc.completeTotpLogin(r.value.challengeToken, "123456")).ok).toBe(true);
  });

  it("an owner-portal link asks for it as well, and still leads to the portal (RBAC-12)", async () => {
    const { svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const link = async () => {
      const { token } = await svc.requestMagicLink(signup.email, "owner_portal", "en");
      const r = await svc.consumeMagicLink(token!, "dev-4");
      if (!r.ok) throw new Error(r.error.code);
      expect(r.value.purpose).toBe("owner_portal");
      return r.value;
    };
    expect((await link()).kind).toBe("session");
    // somebody who has places with one manager and works for another set a second factor up
    await svc.beginTotpEnrolment(su.value.user.id);
    await svc.confirmTotpEnrolment(su.value.user.id, "123456");
    const asked = await link();
    if (asked.kind !== "totp_required") throw new Error("expected totp challenge");
    const done = await svc.completeTotpLogin(asked.challengeToken, "123456");
    expect(done.ok && done.value.purpose).toBe("owner_portal");
    // a password was for the console
    const login = await svc.login(signup.email, signup.password, "dev-4");
    if (!login.ok || login.value.kind !== "totp_required") throw new Error();
    const console_ = await svc.completeTotpLogin(login.value.challengeToken, "123456");
    expect(console_.ok && console_.value.purpose).toBe("login");
  });
});
