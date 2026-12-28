import { AccountService, type AccountView, type Id, type Result } from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzleIdentityRepository,
  silencePerson,
  withoutTenant,
  withTenant,
} from "@pms/db";
import { memberships } from "./auth-flows";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { currentSession, requestId, thisBrowser, type CurrentSession } from "./session";

const signedOut = () =>
  new HttpProblem(401, "unauthenticated", "Sign in required", "Sign in required");

/**
 * Somebody's own account (spec 02 §2.6a). Who is signed in decides, not a role: the same name and
 * password open every organization they work for. A refusal is returned and not thrown, because a wrong
 * password or code has to be counted.
 */
async function mine<T>(
  work: (account: AccountService, who: CurrentSession) => Promise<T>,
): Promise<T> {
  const who = await currentSession();
  if (!who) throw signedOut();
  const c = await container();
  return withoutTenant(c.db.db, (tx) =>
    work(
      new AccountService({
        repo: new DrizzleIdentityRepository(tx),
        hasher: c.hasher,
        totp: c.totp,
        crypto: c.crypto,
        mailer: c.mailer,
        clock: c.clock,
      }),
      who,
    ),
  );
}

function must<T>(r: Result<T>): T {
  if (!r.ok) throw new HttpProblem(422, r.error.code, r.error.message, r.error.message);
  return r.value;
}

export async function loadAccount(): Promise<AccountView> {
  const view = await mine((account, who) => account.view(who.userId, who.sessionId));
  if (!view) throw signedOut();
  return view;
}

export async function rename(name: string): Promise<void> {
  must(await mine((account, who) => account.rename(who.userId, name)));
}

export async function choosePassword(old: string, next: string): Promise<void> {
  must(
    await mine((account, who) => account.choosePassword(who.userId, who.sessionId, { old, next })),
  );
  await quietElsewhere();
  await noted("account:password");
}

export async function beginTwoStep(password: string): Promise<{ secret: string; uri: string }> {
  return must(
    await mine((account, who) => account.beginTwoStep(who.userId, who.sessionId, password)),
  );
}

export async function confirmTwoStep(code: string): Promise<string[]> {
  const { codes } = must(await mine((account, who) => account.confirmTwoStep(who.userId, code)));
  await noted("account:two_step_on");
  return codes;
}

export async function renewRecoveryCodes(code: string): Promise<string[]> {
  const { codes } = must(
    await mine((account, who) => account.renewRecoveryCodes(who.userId, code)),
  );
  await noted("account:recovery_codes");
  return codes;
}

export async function switchOffTwoStep(code: string): Promise<void> {
  must(await mine((account, who) => account.switchOffTwoStep(who.userId, code)));
  await noted("account:two_step_off");
}

export async function signOutDevice(sessionId: Id): Promise<void> {
  const ended = await mine((account, who) => account.signOutDevice(who.userId, sessionId));
  if (!ended) return;
  const { browser } = ended;
  if (browser) await quiet({ browser });
  await noted("account:sign_out_device");
}

export async function signOutElsewhere(): Promise<void> {
  await mine((account, who) => account.signOutElsewhere(who.userId, who.sessionId));
  await quietElsewhere();
  await noted("account:sign_out_elsewhere");
}

/** A phone that was signed out from here rings for nobody any more (spec 09 §9.13, RING-7). */
async function quiet(where: Parameters<typeof silencePerson>[3]): Promise<void> {
  const [c, who] = await Promise.all([container(), currentSession()]);
  if (!who) return;
  for (const { orgId } of await memberships(who.userId))
    await asSystem(c.db.db, orgId, (tx) =>
      silencePerson(tx, orgId, who.userId, where, c.clock.now().toString()),
    );
}
const quietElsewhere = async () => quiet({ allBut: await thisBrowser() });

/** In the activity log of every organization they work for: it is the door to each of them. */
async function noted(action: string): Promise<void> {
  const [c, who, rid] = await Promise.all([container(), currentSession(), requestId()]);
  if (!who) return;
  const actor = { type: "user" as const, id: who.userId };
  for (const { orgId } of await memberships(who.userId))
    await withTenant(c.db.db, { orgId, actor, requestId: rid }, (tx) =>
      new DrizzleAuditWriter(tx, c.sha256Hex).append({
        orgId,
        actor,
        action,
        subject: { kind: "user", id: who.userId },
        surface: "web",
        requestId: rid,
        occurredAt: c.clock.now().toString(),
      }),
    );
}
