import { describe, expect, it } from "vitest";
import { setup, signup } from "./memory.fixtures.js";

/** Ana, signed in with her password on two computers. */
async function ana() {
  const h = setup();
  const su = await h.svc.signUp(signup);
  if (!su.ok) throw new Error(su.error.message);
  const other = await h.svc.login(signup.email, signup.password, "dev-2");
  if (!other.ok || other.value.kind !== "session") throw new Error("expected a session");
  return {
    ...h,
    id: su.value.user.id,
    here: su.value.tokens.sessionId,
    elsewhere: other.value.tokens.sessionId,
    kinds: () => h.sent.filter((m) => m.template === "account_notice").map((m) => m.params.kind),
    async byLink() {
      const { token } = await h.svc.requestMagicLink(signup.email, "new_password", "en");
      const r = await h.svc.consumeMagicLink(token!, "dev-3");
      if (!r.ok || r.value.kind !== "session") throw new Error("expected a session");
      expect(r.value.purpose).toBe("new_password");
      return r.value.tokens.sessionId;
    },
  };
}
const NEXT = "a much better password";

describe("AccountService", () => {
  it("changes the password for whoever knows the old one, and signs out everywhere else", async () => {
    const a = await ana();
    const choose = (old: string, next = NEXT) =>
      a.account.choosePassword(a.id, a.here, { old, next });
    expect(await choose(signup.password, "short")).toMatchObject({
      error: { code: "identity.weak_password" },
    });
    expect(await choose("not the old one")).toMatchObject({
      error: { code: "identity.invalid_credentials" },
    });
    expect(a.kinds()).toEqual([]);
    expect((await choose(signup.password)).ok).toBe(true);
    expect((await a.account.view(a.id, a.here))?.devices.map((d) => d.id)).toEqual([a.here]);
    expect((await a.svc.login(signup.email, signup.password, "dev-1")).ok).toBe(false);
    expect((await a.svc.login(signup.email, NEXT, "dev-1")).ok).toBe(true);
    expect(a.kinds()).toEqual(["password_changed"]);
  });

  it("does not let somebody at an open computer guess the old password", async () => {
    const a = await ana();
    const guess = (old: string) => a.account.choosePassword(a.id, a.here, { old, next: NEXT });
    for (let i = 0; i < 5; i++) await guess(`guess ${String(i)}`);
    expect(await guess(signup.password)).toMatchObject({ error: { code: "identity.locked" } });
  });

  it("replaces a forgotten password after a link from the mailbox, for a quarter of an hour", async () => {
    const a = await ana();
    const session = await a.byLink();
    expect((await a.account.view(a.id, session))?.oldPassword).toBe("forgotten");
    expect((await a.account.view(a.id, a.here))?.oldPassword).toBe("asked");
    a.clock.advance({ minutes: 16 });
    expect((await a.account.view(a.id, session))?.oldPassword).toBe("asked");
    expect((await a.account.choosePassword(a.id, session, { old: "", next: NEXT })).ok).toBe(false);
    const again = await a.byLink();
    expect((await a.account.choosePassword(a.id, again, { old: "", next: NEXT })).ok).toBe(true);
    expect((await a.svc.login(signup.email, NEXT, "dev-1")).ok).toBe(true);
    // somebody who only ever came in through links has no old password to be asked for
    const rita = await a.svc.createPasswordlessUser({
      email: "r@x.pt",
      name: "Rita",
      locale: "pt",
    });
    if (!rita.ok) throw new Error();
    expect((await a.account.view(rita.value.id, a.here))?.oldPassword).toBe("never");
  });

  it("keeps the second step on until a code says otherwise", async () => {
    const a = await ana();
    expect(await a.account.beginTwoStep(a.id, a.here, "somebody passing by")).toMatchObject({
      error: { code: "identity.invalid_credentials" },
    });
    await a.account.beginTwoStep(a.id, a.here, signup.password);
    // not asked for before the app has proven that it knows the key
    expect(await a.svc.login(signup.email, signup.password, "d")).toMatchObject({
      value: { kind: "session" },
    });
    const on = await a.account.confirmTwoStep(a.id, "123 456");
    if (!on.ok) throw new Error(on.error.message);
    expect(on.value.codes).toHaveLength(8);
    expect(new Set(on.value.codes).size).toBe(8);
    for (const c of on.value.codes) expect(c).toMatch(/^([a-km-np-z2-9]{4}-){3}[a-km-np-z2-9]{4}$/);
    expect(await a.account.beginTwoStep(a.id, a.here, signup.password)).toMatchObject({
      error: { code: "identity.two_step_on" },
    });
    expect((await a.account.view(a.id, a.here))?.twoStep).toBe(true);
    expect((await a.account.switchOffTwoStep(a.id, "000000")).ok).toBe(false);
    expect((await a.account.switchOffTwoStep(a.id, "123456")).ok).toBe(true);
    expect(await a.account.view(a.id, a.here)).toMatchObject({
      twoStep: false,
      recoveryCodesLeft: 0,
    });
    expect(a.kinds()).toEqual(["two_step_on", "two_step_off"]);
  });

  it("lets a recovery code in once when the phone is lost", async () => {
    const a = await ana();
    await a.account.beginTwoStep(a.id, a.here, signup.password);
    const on = await a.account.confirmTwoStep(a.id, "123456");
    if (!on.ok) throw new Error(on.error.message);
    const signIn = async (code: string) => {
      const login = await a.svc.login(signup.email, signup.password, "dev-5");
      if (!login.ok || login.value.kind !== "totp_required") throw new Error("expected a question");
      return (await a.svc.completeTotpLogin(login.value.challengeToken, code)).ok;
    };
    const [first, second] = on.value.codes;
    expect(await signIn(first!.toUpperCase().replace(/-/g, " "))).toBe(true);
    expect(await signIn(first!)).toBe(false);
    expect((await a.account.view(a.id, a.here))?.recoveryCodesLeft).toBe(7);
    // new ones, asked for with one of the old, end the rest
    const fresh = await a.account.renewRecoveryCodes(a.id, second!);
    if (!fresh.ok) throw new Error(fresh.error.message);
    expect(await signIn(on.value.codes[2]!)).toBe(false);
    expect(await signIn(fresh.value.codes[0]!)).toBe(true);
    expect(a.kinds()).toEqual(["two_step_on", "recovery_codes"]);
  });

  it("lists where they are signed in, this one first, and ends their own sessions only", async () => {
    const a = await ana();
    const bea = await a.svc.signUp({
      ...signup,
      email: "bea@x.pt",
      organization: { ...signup.organization, slug: "bea" },
    });
    if (!bea.ok) throw new Error(bea.error.message);
    const seen = async () =>
      (await a.account.view(a.id, a.here))?.devices.map((d) => [d.id, d.here]);
    expect(await seen()).toEqual([
      [a.here, true],
      [a.elsewhere, false],
    ]);
    expect(await a.account.signOutDevice(a.id, bea.value.tokens.sessionId)).toBeNull();
    expect((await a.svc.refresh(bea.value.tokens.refreshToken, "dev-1")).ok).toBe(true);
    expect((await a.account.signOutDevice(a.id, a.elsewhere))?.id).toBe(a.elsewhere);
    expect(await seen()).toEqual([[a.here, true]]);
    await a.svc.login(signup.email, signup.password, "dev-7");
    await a.account.signOutElsewhere(a.id, a.here);
    expect(await seen()).toEqual([[a.here, true]]);
    expect((await a.account.rename(a.id, "  ")).ok).toBe(false);
    await a.account.rename(a.id, " Ana Sousa ");
    expect((await a.account.view(a.id, a.here))?.name).toBe("Ana Sousa");
  });
});
