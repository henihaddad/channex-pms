import { describe, expect, it } from "vitest";
import { Id } from "../shared/id.js";
import type { AccountService } from "./account.js";
import { setup, signup } from "./memory.fixtures.js";
import type { IdentityService } from "./service.js";
import type { GrantRecord } from "./types.js";

/** Switched on with the first code from the app. */
async function twoStep(account: AccountService, userId: Id, sessionId: Id): Promise<void> {
  const begun = await account.beginTwoStep(userId, sessionId, signup.password);
  expect(begun.ok && begun.value.uri).toContain("otpauth://totp/OTAbridge:");
  expect((await account.confirmTwoStep(userId, "000000")).ok).toBe(false);
  expect((await account.confirmTwoStep(userId, "123456")).ok).toBe(true);
}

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

  it("requires TOTP once enrolled and completes with a valid code", async () => {
    const { svc, account, clock } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    await twoStep(account, su.value.user.id, su.value.tokens.sessionId);
    const ask = async () => {
      const login = await svc.login(signup.email, signup.password, "dev-2");
      if (!login.ok || login.value.kind !== "totp_required") throw new Error("expected a question");
      return login.value.challengeToken;
    };
    const question = await ask();
    // a slip of the finger is not the end of it
    expect((await svc.completeTotpLogin(question, "999999")).ok).toBe(false);
    expect((await svc.completeTotpLogin(question, "123 456")).ok).toBe(true);
    expect((await svc.completeTotpLogin(question, "123456")).ok).toBe(false);
    const late = await ask();
    clock.advance({ minutes: 6 });
    expect((await svc.completeTotpLogin(late, "123456")).ok).toBe(false);
  });

  it("counts wrong codes across sign-ins: knowing the password buys no new guesses", async () => {
    const { svc, account, clock } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    await twoStep(account, su.value.user.id, su.value.tokens.sessionId);
    const guess = async (code: string) => {
      const login = await svc.login(signup.email, signup.password, "dev-2");
      if (!login.ok || login.value.kind !== "totp_required") throw new Error("expected a question");
      const r = await svc.completeTotpLogin(login.value.challengeToken, code);
      return r.ok ? "in" : r.error.code;
    };
    for (let i = 0; i < 5; i++) expect(await guess("999999")).toBe("identity.totp_invalid");
    expect(await guess("123456")).toBe("identity.locked");
    clock.advance({ minutes: 16 });
    expect(await guess("999999")).toBe("identity.totp_invalid");
    clock.advance({ minutes: 16 });
    expect(await guess("123456")).toBe("identity.locked"); // twice as long the second time
    clock.advance({ minutes: 15 });
    expect(await guess("123456")).toBe("in");
    // a stranger who types wrong passwords closes the password, not the way through the mailbox
    for (let i = 0; i < 5; i++) await svc.login(signup.email, "wrong", "dev-9");
    const { token } = await svc.requestMagicLink(signup.email, "login", "en");
    const link = await svc.consumeMagicLink(token!, "dev-2");
    if (!link.ok || link.value.kind !== "totp_required") throw new Error("expected a question");
    expect((await svc.completeTotpLogin(link.value.challengeToken, "123456")).ok).toBe(true);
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
    const { repo, svc, sent } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const orgId = su.value.organization.id;
    const inv = await svc.invite({
      orgId,
      email: "bob@example.com",
      invitedBy: su.value.user.id,
      locale: "en",
      orgName: "Coastal",
      grant: {
        roleKey: "property_manager",
        customRoleId: null,
        scopeType: "organization",
        scopeId: orgId,
        overrides: null,
        expiresAt: null,
      },
    });
    if (!inv.ok) throw new Error();
    expect(sent.at(-1)).toMatchObject({ to: "bob@example.com", template: "invitation" });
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
      // the page they accept it on: mails to the team come in it from now on (spec 13 §13.8)
      locale: "fr",
      deviceFingerprint: "d",
    });
    expect(acc.ok && acc.value.user.locale).toBe("fr");
    expect(
      repo.grants.find((g) => g.subjectId === (acc.ok ? acc.value.user.id : "")),
    ).toMatchObject({ roleKey: "property_manager" });
    expect(
      (await svc.acceptInvitation(inv.value.token, { name: "Bob", deviceFingerprint: "d" })).ok,
    ).toBe(false);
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

  it("leaves who owns the organization to its owners (RBAC-11)", async () => {
    const { repo, svc } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const [ownerGrant] = repo.grants;
    const [admin, second] = [Id.next(), Id.next()];
    await repo.createGrant({
      ...ownerGrant!,
      id: Id.next(),
      subjectId: admin,
      roleKey: "org_admin",
    });
    const invite = (roleKey: string, invitedBy: Id) =>
      svc.invite({
        orgId: su.value.organization.id,
        email: "eve@example.com",
        invitedBy,
        locale: "en",
        orgName: "Coastal",
        grant: {
          roleKey,
          customRoleId: null,
          scopeType: "organization",
          scopeId: su.value.organization.id,
          overrides: null,
          expiresAt: null,
        },
      });
    const refused = await invite("org_owner", admin);
    expect(refused.ok ? null : refused.error.code).toBe("identity.owners_only");
    expect((await invite("org_admin", admin)).ok).toBe(true);
    expect((await invite("org_owner", su.value.user.id)).ok).toBe(true);
    // there is a second owner now, and still the admin takes neither of them out
    const other: GrantRecord = { ...ownerGrant!, id: Id.next(), subjectId: second };
    await repo.createGrant(other);
    const out = await svc.revokeGrant(other, admin);
    expect(out.ok ? null : out.error.code).toBe("identity.owners_only");
    expect(repo.grants.filter((g) => g.roleKey === "org_owner")).toHaveLength(2);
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
    const { svc, account } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    await twoStep(account, su.value.user.id, su.value.tokens.sessionId);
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

  it("asks for the second factor whatever the link was for, and remembers where it led", async () => {
    const { svc, account } = setup();
    const su = await svc.signUp(signup);
    if (!su.ok) throw new Error();
    const portal = async () => {
      const { token } = await svc.requestMagicLink(signup.email, "owner_portal", "en");
      const r = await svc.consumeMagicLink(token!, "dev-4");
      if (!r.ok) throw new Error(r.error.message);
      expect(r.value.purpose).toBe("owner_portal");
      return r.value;
    };
    // whoever has not switched it on goes straight to the portal
    expect((await portal()).kind).toBe("session");
    await twoStep(account, su.value.user.id, su.value.tokens.sessionId);
    const asked = await portal();
    if (asked.kind !== "totp_required") throw new Error("expected totp challenge");
    const done = await svc.completeTotpLogin(asked.challengeToken, "123456");
    expect(done.ok && done.value.purpose).toBe("owner_portal");
  });

  describe("an invitation to an address that has an account", () => {
    const invite = async (svc: IdentityService, by: Id, email: string) => {
      const inv = await svc.invite({
        orgId: Id.next(),
        email,
        invitedBy: by,
        locale: "en",
        orgName: "Other House",
        grant: {
          roleKey: "cleaner",
          customRoleId: null,
          scopeType: "organization",
          scopeId: Id.next(),
          overrides: null,
          expiresAt: null,
        },
      });
      if (!inv.ok) throw new Error(inv.error.message);
      return inv.value.token;
    };

    it("makes them a member and signs nobody in: they do that as always", async () => {
      const { repo, svc } = setup();
      const su = await svc.signUp(signup);
      if (!su.ok) throw new Error();
      const token = await invite(svc, su.value.user.id, signup.email);
      expect(await svc.readInvitation(token)).toEqual({
        email: "ana@example.com",
        roleKey: "cleaner",
        known: true,
      });
      const sessions = repo.sessions.size;
      const acc = await svc.acceptInvitation(token, {
        name: "Somebody else",
        password: "a password of their own",
        deviceFingerprint: "d",
      });
      expect(acc.ok && acc.value.tokens).toBeNull();
      expect(repo.sessions.size).toBe(sessions);
      expect(repo.grants.filter((g) => g.subjectId === su.value.user.id)).toHaveLength(2);
      // the account is as it was
      expect((await svc.login(signup.email, signup.password, "d")).ok).toBe(true);
      expect((await svc.login(signup.email, "a password of their own", "d")).ok).toBe(false);
      expect((await repo.findUserById(su.value.user.id))?.name).toBe(signup.name);
      expect(await svc.readInvitation(token)).toBeNull();
    });

    it("lets a property owner, whom only links let in so far, choose a password", async () => {
      const { svc } = setup();
      const su = await svc.signUp(signup);
      const owner = await svc.createPasswordlessUser({
        email: "rita@example.com",
        name: "Rita",
        locale: "pt",
      });
      if (!su.ok || !owner.ok) throw new Error();
      const token = await invite(svc, su.value.user.id, "rita@example.com");
      expect(await svc.readInvitation(token)).toMatchObject({ known: false });
      expect((await svc.acceptInvitation(token, { name: "Rita", deviceFingerprint: "d" })).ok).toBe(
        false,
      );
      const acc = await svc.acceptInvitation(token, {
        name: "Rita Sousa",
        password: "a strong password!",
        deviceFingerprint: "d",
      });
      expect(acc.ok && acc.value.tokens).toBeTruthy();
      expect(acc.ok && acc.value.user).toMatchObject({ id: owner.value.id, locale: "pt" });
      expect((await svc.login("rita@example.com", "a strong password!", "d")).ok).toBe(true);
    });
  });
});
