import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Id,
  noticeText,
  type AutoAnswer,
  type NoticeSettings,
  type PushMessage,
  type PushPayload,
  type PushTarget,
} from "@pms/core";
import {
  DrizzleAutoAnswerRepository,
  DrizzleNoticeRepository,
  DrizzlePushRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
} from "@pms/db";
import { runInbox } from "./auto-answers.js";
import { lookForNews, orgsToTell, tellPeople, type NoticeDeps } from "./notices.js";
import { inboxBench, PARKING, WIFI } from "./testing/inbox.js";

/**
 * Whom a guest's message reaches where the place answers by itself (spec 09 NOTIFY-10): nobody, as
 * long as the answer goes out in time; everybody who can answer, as soon as it is theirs.
 */
const bench = inboxBench({ slug: "o-quiet", seed: 21, at: "2026-10-01T09:00:00Z" });
const { clock, crypto, house, orgId, staff, inOrg, repo, now, deps, guide, reply } = bench;

/** Two people answer guests here: one looks when needed, the other wants to hear of everything. */
const SAM = staff.id;
const BO = Id.next();
const NAMES: Record<string, string> = { [SAM]: "Sam", [BO]: "Bo" };

const pushed: Array<{ to: string } & PushPayload["notification"]> = [];
const notices = (): NoticeDeps => ({
  ...{ db: bench.db(), clock, crypto, log: bench.log, appUrl: "https://app.example.com" },
  mailer: { send: async () => {} },
  push: {
    newKey: async () => ({ publicKey: "pub", privateKey: "priv" }),
    send: async (to: PushTarget, m: PushMessage) => {
      const { notification } = JSON.parse(m.payload) as PushPayload;
      pushed.push({ to: to.endpoint.split("/").at(-1)!, ...notification });
      return "sent";
    },
  },
});
const look = () => lookForNews(notices(), orgId);
/** The phones that rang, and what they show. */
const rang = async (): Promise<string[]> => {
  pushed.length = 0;
  await tellPeople(notices(), orgId);
  return pushed.map((p) => `${p.to}: ${p.body}`).sort();
};
const decide = () => runInbox(deps(), orgId);
/** What stands open in everybody's list: "Bo message_new …". */
const told = async (): Promise<string[]> => {
  const open = await inOrg(async (tx) => {
    const found = [];
    for (const id of [SAM, BO])
      found.push(
        ...(await new DrizzleNoticeRepository(tx, orgId, crypto).list(
          { id, can: () => true },
          { limit: 5 },
        )),
      );
    return found.filter((n) => n.settledAt === null && n.seenAt === null);
  });
  return open.map(
    (n) =>
      `${NAMES[n.userId]!} ${n.kind}: ${noticeText(n, n.names, "en", clock.now().epochMilliseconds).body}`,
  );
};
const wants = (userId: string, over: Partial<NoticeSettings>) =>
  inOrg((tx) =>
    new DrizzleNoticeRepository(tx, orgId, crypto).saveSettings(userId, over as NoticeSettings),
  );
const set = (over: Partial<AutoAnswer> = {}) =>
  repo((r) =>
    r.setAutoAnswer(house.id, { on: true, minutes: 5, hours: null, keep: [], ...over }, now()),
  );

let days = 0;
/** A guest of their own for every case, who writes now. */
async function guest(): Promise<(body: string) => Promise<string>> {
  const from = Date.parse("2026-10-20") + 3 * days++ * 86_400_000;
  const date = (plus: number) => new Date(from + plus * 86_400_000).toISOString().slice(0, 10);
  const booking = await bench.sell(date(0), date(2));
  await look();
  await inOrg((tx) =>
    tx.execute(sql`update notification set settled_at = ${now()}, push_at = null`),
  );
  return async (body) => {
    const thread = await bench.guestWrites(booking, body);
    // the database has a clock of its own
    await inOrg((tx) =>
      tx.execute(
        sql`update message set created_at = ${now()} where thread_id = ${thread} and sent_at = ${now()}`,
      ),
    );
    return thread;
  };
}

beforeAll(async () => {
  await bench.open();
  await withoutTenant(bench.db(), async (tx) => {
    await tx
      .insert(schema.user)
      .values({ id: BO, name: "Bo", email: "bo@example.com", locale: "en" });
    for (const id of [SAM, BO]) {
      const sessionId = Id.next();
      await tx.insert(schema.session).values({
        ...{ id: sessionId, userId: id, refreshHash: id, deviceFingerprint: id },
        expiresAt: "2036-01-01T00:00:00Z",
      });
      const name = NAMES[id]!;
      const target = {
        endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
        p256dh: "k",
        auth: "a",
      };
      await new DrizzlePushRepository(tx, crypto).add({ userId: id, sessionId, target, name });
    }
  });
  await inOrg((tx) =>
    tx.insert(schema.grant).values(
      [SAM, BO].map((subjectId) => ({
        ...{ id: Id.next(), orgId, subjectType: "user", subjectId, roleKey: "org_owner" },
        ...{ scopeType: "organization", scopeId: orgId },
      })),
    ),
  );
  await wants(BO, { everyMessage: true });
  await set();
  await look();
});
afterAll(bench.close);
beforeEach(async () => {
  clock.advance({ minutes: 60 });
  await decide();
  await look();
  await inOrg((tx) =>
    tx.execute(
      sql`update notification set seen_at = ${now()}, settled_at = ${now()}, push_at = null, mail_at = null`,
    ),
  );
});

describe("a message the place answers by itself", () => {
  it("rings nobody but whoever wants to hear of every message, and is nobody's once it is out", async () => {
    await (
      await guest()
    )("Is there parking?");
    expect(await rang()).toEqual([]);
    clock.advance({ seconds: 50 });
    await decide();
    // it is on the phone at once: the guest had their moment to write on
    expect(await rang()).toEqual([
      "Bo: Is there parking? · The answer goes out by itself at 11:05.",
    ]);
    expect(await told()).toHaveLength(1);
    clock.advance({ minutes: 5 });
    expect((await decide()).answered).toBe(1);
    await look();
    expect(await told()).toEqual([]);
  });

  it("rings everybody for what it leaves to them, a minute after it came", async () => {
    await (
      await guest()
    )("Do you have a sauna?");
    expect([await rang(), await told()]).toEqual([[], []]);
    clock.advance({ seconds: 50 });
    await decide();
    expect(await rang()).toEqual(["Bo: Do you have a sauna?", "Sam: Do you have a sauna?"]);
    // once, however often anybody looks
    clock.advance({ minutes: 1 });
    await decide();
    expect(await rang()).toEqual([]);
    clock.advance({ minutes: 30 });
    expect(await rang()).toEqual([
      expect.stringMatching(/^Bo: Alfama Loft, since \d\d:\d\d$/),
      expect.stringMatching(/^Sam: Alfama Loft, since \d\d:\d\d$/),
    ]);
  });

  it("rings again for whoever heard that it goes by itself, when it does not after all", async () => {
    await (
      await guest()
    )("Is there parking?");
    clock.advance({ minutes: 1 });
    await decide();
    expect(await rang()).toHaveLength(1);
    // somebody rewrites the guide in the meantime
    await guide([WIFI]);
    clock.advance({ minutes: 5 });
    await decide();
    expect(await rang()).toEqual(["Bo: Is there parking?", "Sam: Is there parking?"]);
    await guide([PARKING, WIFI]);
  });

  it("does not wait for the worker where it cannot wait", async () => {
    await (
      await guest()
    )("Help, there is water coming through the ceiling!");
    expect(await rang()).toHaveLength(2);
    await decide();
    expect(await rang()).toEqual([]);
  });

  it("tells of a message nobody has looked at after three minutes", async () => {
    await (
      await guest()
    )("Is there parking?");
    await look();
    clock.advance({ minutes: 2 });
    expect([await look(), await told()]).toEqual([0, []]);
    clock.advance({ minutes: 1, seconds: 30 });
    expect(await orgsToTell(bench.db(), now())).toContain(orgId);
    await look();
    expect(await told()).toEqual([
      "Sam message_new: Is there parking?",
      "Bo message_new: Is there parking?",
    ]);
  });
});

describe("an answer that does not go out in time", () => {
  it("is told with its hour, and only once", async () => {
    // ten in the evening in Lisbon; it may answer from eight on
    clock.set("2026-10-03T21:00:00Z");
    await set({ hours: { from: "08:00", to: "21:00" } });
    await (
      await guest()
    )("Is there parking?");
    clock.advance({ minutes: 1 });
    await decide();
    await look();
    const goes = "message_new: Is there parking? · The answer goes out by itself at 08:00.";
    expect(await told()).toEqual([`Sam ${goes}`, `Bo ${goes}`]);
    // they know when it goes: nobody hears after half an hour that the guest still waits
    clock.advance({ minutes: 30 });
    expect([await look(), await told()]).toEqual([0, [`Sam ${goes}`, `Bo ${goes}`]]);
    // the worker is down when its time comes
    clock.set("2026-10-04T07:02:00Z");
    expect(await look()).toBe(0);
    clock.set("2026-10-04T07:04:00Z");
    expect(await orgsToTell(bench.db(), now())).toContain(orgId);
    await look();
    expect(await told()).toEqual([
      "Sam message_waiting: Alfama Loft, since Sat 3 Oct, 22:00",
      "Bo message_waiting: Alfama Loft, since Sat 3 Oct, 22:00",
    ]);
    await set({ hours: null });
  });

  it("is everybody's when the place stops answering, and nobody's news when one of them stops it", async () => {
    const record = <T>(fn: (r: DrizzleAutoAnswerRepository) => Promise<T>) =>
      inOrg((tx) => fn(new DrizzleAutoAnswerRepository(tx, orgId, crypto)));
    const write = await guest();
    const thread = await write("Is there parking?");
    clock.advance({ minutes: 1 });
    await decide();
    await look();
    await inOrg((tx) =>
      tx.execute(sql`update notification set seen_at = ${now()}, push_at = null`),
    );
    await record((r) => r.stop(thread, SAM, now()));
    clock.advance({ minutes: 1 });
    expect([await look(), await told()]).toEqual([0, []]);
    // let go again: on its way within the minute
    await record((r) => r.resume(thread, now()));
    expect(await rang()).toEqual([]);
    await reply(thread, "Yes, in the garage.");

    clock.advance({ minutes: 1 });
    await write("And what is the Wi-Fi password?");
    clock.advance({ minutes: 1 });
    await decide();
    await look();
    expect(await told()).toHaveLength(1);
    clock.advance({ minutes: 1 });
    await set({ on: false });
    await decide();
    await look();
    expect(await told()).toEqual([
      "Sam message_new: And what is the Wi-Fi password?",
      "Bo message_new: And what is the Wi-Fi password?",
    ]);
    await set();
  });

  it("asks for a look when something was decided, and not when a guest only says thank you", async () => {
    const asked = async () =>
      (
        await withoutTenant(bench.db(), (tx) =>
          rawRows<{ n: number }>(
            tx,
            sql`select count(*)::int as n from outbox_event where type = 'notify.look' and org_id = ${orgId}`,
          ),
        )
      )[0]!.n;
    const write = await guest();
    const thread = await write("Is there parking?");
    const before = await asked();
    await decide();
    expect(await asked()).toBe(before + 1);
    // looked at again because somebody is writing: nothing was decided
    await decide();
    expect(await asked()).toBe(before + 1);
    await reply(thread, "Yes, in the garage.");
    clock.advance({ minutes: 1 });
    await write("Thank you!");
    const then = await asked();
    await decide();
    expect(await asked()).toBe(then);
  });
});

describe("a screen that others can see (NOTIFY-11)", () => {
  it("says what happened and where, without a name or a word of the guest", async () => {
    await wants(SAM, { discreet: true });
    await (
      await guest()
    )("Do you have a sauna?");
    clock.advance({ minutes: 1 });
    await decide();
    pushed.length = 0;
    await tellPeople(notices(), orgId);
    const [sam] = pushed.filter((p) => p.to === "Sam");
    const [bo] = pushed.filter((p) => p.to === "Bo");
    expect(sam).toMatchObject({ body: "Wrote a message." });
    expect(sam!.title).toBe("A guest · Alfama Loft");
    expect(bo!.title).toMatch(/^Guest .+ · Alfama Loft$/);
    // where only they look, it says all of it
    expect(await told()).toContain("Sam message_new: Do you have a sauna?");
  });
});
