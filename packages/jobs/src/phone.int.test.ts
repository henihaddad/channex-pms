import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  byCharacter,
  DEFAULT_AUTOPILOT,
  FakePushSender,
  Id,
  NEW_PHONE,
  type DomainEvent,
  type Mailer,
  type PhoneSetting,
} from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleGuideRepository,
  DrizzlePhoneRepository,
  schema,
  silenceBrowser,
  sql,
  withoutTenant,
  type RingWhy,
} from "@pms/db";
import { runAutopilot } from "./autopilot.js";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { syncRequests } from "./messaging.js";
import { deliverNotice, notifyTeam } from "./notifications.js";
import { forgetOldRings, ringOnce, ringPhones } from "./phone.js";

/**
 * Phones (spec 09 §9.13): who is rung for what, and above all what nobody is rung for. The clock is
 * at 10:00 in Lisbon on 1 October unless a test says otherwise.
 */
let h: TestHouse;
let push: FakePushSender;
const RUI = Id.next();
const mails: Parameters<Mailer["send"]>[0][] = [];
let mailIsDown = false;
const mailer: Mailer = {
  send: async (m) => {
    if (mailIsDown) throw new Error("mail transport failed: 503");
    mails.push(m);
  },
};

const phones = <T>(fn: (r: DrizzlePhoneRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzlePhoneRepository(tx, h.ORG, h.crypto)));
const keys = (name: string) => ({
  endpoint: `https://web.push.apple.com/${name}`,
  p256dh: "p",
  auth: "a",
});
const nowIso = () => h.clock.now().toString();
const hasPhone = async (
  id: string,
  name: string,
  o: { kind?: "user" | "cleaner"; browser?: string | null; again?: boolean } = {},
): Promise<string> =>
  (await phones((r) =>
    r.register({ kind: o.kind ?? "user", id }, keys(name), {
      label: "iPhone",
      browser: o.browser === undefined ? `b-${name}` : o.browser,
      nowIso: nowIso(),
      again: o.again ?? false,
    }),
  )) ?? "not on";
const wants = (id: string, more: Partial<PhoneSetting>) =>
  phones((r) => r.saveSetting(id, { ...NEW_PHONE, timezone: "Europe/Lisbon", ...more }));
const deps = () => ({
  ...h.deps(),
  db: h.handle.db,
  // a house in disorder is passed over in the worker; here it is a failure
  log: Object.assign(Object.create(h.log) as typeof h.log, {
    error: (o: { err?: Error }) => {
      throw o.err ?? new Error("logged");
    },
  }),
  push,
  appUrl: "https://pms.example",
});

interface Shown {
  on: string;
  title: string;
  body: string;
  page: string;
  badge?: string;
}
/** The worker goes round once: what each phone shows then. */
async function rings(): Promise<Shown[]> {
  const events = await h.work();
  for (const e of events)
    if (e.type.startsWith("notify.")) await deliverNotice({ ...deps(), mailer }, e);
  return look();
}
async function look(): Promise<Shown[]> {
  push.sent.length = 0;
  await ringPhones(deps(), h.ORG);
  return push.sent.map(({ to, message }) => {
    const { notification: n } = JSON.parse(message.body) as {
      notification: { title: string; body: string; navigate: string; app_badge?: string };
    };
    return {
      on: to.endpoint.split("/").at(-1)!,
      title: n.title,
      body: n.body.replace(/[\u00a0\u2009\u202f]/g, " ").replace(/ [–-] /g, "–"),
      page: n.navigate.replace("https://pms.example", ""),
      ...(n.app_badge === undefined ? {} : { badge: n.app_badge }),
    };
  });
}
/** Why the last things did not ring, or not yet. */
const why = async (id: string, limit = 1): Promise<(RingWhy | null)[]> =>
  (await phones((r) => r.log(id, limit))).map((l) => l.why);

beforeAll(async () => {
  h = await openTestHouse("phones");
  await withoutTenant(h.handle.db, async (tx) => {
    await tx.insert(schema.user).values({
      id: RUI,
      email: "rui@example.com",
      name: "Rui",
      passwordHash: "x",
      locale: "fr",
    });
    for (const [subjectId, roleKey] of [
      [h.MANAGER, "org_owner"],
      [RUI, "property_manager"],
    ] as const) {
      await tx.insert(schema.orgMembership).values({ userId: subjectId, orgId: h.ORG });
      await tx.insert(schema.grant).values({
        id: Id.next(),
        orgId: h.ORG,
        subjectType: "user",
        subjectId,
        roleKey,
        scopeType: "organization",
        scopeId: h.ORG,
        createdBy: h.MANAGER,
      });
    }
  });
});
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  push = new FakePushSender();
  mails.length = 0;
  mailIsDown = false;
  // a home and phones of its own for every test
  await h.newListing();
  await h.run((tx) => tx.execute(sql`delete from push_device`));
  await h.run((tx) => tx.execute(sql`delete from phone_notice`));
  // guests and requests of the test before
  await h.run((tx) => tx.execute(sql`update message_thread set state = 'closed'`));
  await h.run((tx) => tx.execute(sql`update booking_request set state = 'expired'`));
  await wants(h.MANAGER, {});
  await wants(RUI, {});
});
afterAll(() => h.close());

describe("a booking", () => {
  it("rings once, with what somebody wants to know, and leads to the stay", async () => {
    await hasPhone(h.MANAGER, "ana");
    const b = await h.channel("2026-10-09", "2026-10-12");
    const [shown, ...others] = await rings();
    expect(others).toEqual([]);
    expect(shown).toMatchObject({
      on: "ana",
      title: expect.stringMatching(/^New booking: Chiado Loft \d+$/) as string,
      page: `/reservations/${b.id}`,
    });
    expect(shown!.body).toMatch(/9–12 Oct · 3 nights · Airbnb · €270$/);
    expect(await rings()).toEqual([]);
    expect(await phones((r) => r.log(h.MANAGER, 1))).toMatchObject([
      { kind: "booking", state: "rung", why: null, path: `/reservations/${b.id}` },
    ]);
  });

  it("is told to the others when somebody of the team made it, moved it or called it off", async () => {
    await hasPhone(h.MANAGER, "ana");
    await hasPhone(RUI, "rui");
    const b = await h.direct("2026-10-09", "2026-10-12", { code: false });
    await rings();
    h.clock.advance({ minutes: 5 });
    await h.change(
      b,
      { status: "modified", arrivalDate: "2026-10-10", departureDate: "2026-10-12" },
      RUI,
    );
    const moved = await rings();
    expect(moved.map((s) => s.on)).toEqual(["ana"]);
    expect(moved[0]!.title).toMatch(/^New dates: /);
    expect(moved[0]!.body).toMatch(/10–12 Oct.*before: 9–12 Oct/s);
    h.clock.advance({ minutes: 5 });
    await h.change(
      b,
      { status: "cancelled", arrivalDate: "2026-10-10", departureDate: "2026-10-12" },
      h.MANAGER,
    );
    // and each in their own language
    expect(await rings()).toMatchObject([
      { on: "rui", title: expect.stringMatching(/^Annulation : /) as string },
    ]);
  });

  it("waits for the morning, unless the guest comes tonight; what was called off by then never rings", async () => {
    await hasPhone(h.MANAGER, "ana");
    // 23:30 in Lisbon
    h.clock.set("2026-10-01T22:30:00Z");
    await h.channel("2026-10-20", "2026-10-22");
    const gone = await h.channel("2026-10-24", "2026-10-26");
    expect(await rings()).toEqual([]);
    expect(await why(h.MANAGER, 2)).toEqual(["quiet", "quiet"]);
    await h.channel("2026-10-01", "2026-10-02");
    expect((await rings()).map((s) => s.title.split(":")[0])).toEqual(["New booking"]);
    h.fake.cancelBooking(gone.remote);
    await h.ingest();
    expect(await rings()).toEqual([]);
    h.clock.set("2026-10-02T06:00:00Z");
    // the cancelled one speaks for its booking
    expect((await look()).map((s) => s.title.split(":")[0]!).sort(byCharacter)).toEqual([
      "Cancelled",
      "New booking",
    ]);
  });

  it("is one sentence when many come at once", async () => {
    await hasPhone(h.MANAGER, "ana");
    for (const day of ["05", "08", "11", "14", "17"])
      await h.channel(`2026-10-${day}`, `2026-10-${String(Number(day) + 2).padStart(2, "0")}`);
    const shown = await rings();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).toMatch(/^5 new bookings/);
    expect(shown[0]!.page).toBe("/");
    expect(await rings()).toEqual([]);
  });

  it("of a year that is brought in is no news, and neither is one from before the phone", async () => {
    await hasPhone(h.MANAGER, "ana");
    const now = h.fake.nowSource;
    h.fake.nowSource = () => "2026-08-12T10:00:00Z";
    await h.channel("2026-10-09", "2026-10-12");
    h.fake.nowSource = now;
    expect(await rings()).toEqual([]);

    await h.channel("2026-10-14", "2026-10-15");
    h.clock.advance({ minutes: 1 });
    await hasPhone(RUI, "rui");
    expect((await rings()).map((s) => s.on)).toEqual(["ana"]);
  });

  it("says no more than its reader may see, at the moment it rings", async () => {
    await hasPhone(h.MANAGER, "ana");
    await wants(h.MANAGER, { names: false });
    const role = (key: string) =>
      h.run((tx) =>
        tx.execute(sql`update "grant" set role_key = ${key} where subject_id = ${h.MANAGER}`),
      );
    await h.channel("2026-10-09", "2026-10-12");
    await role("ops_coordinator");
    const [shown] = await rings();
    expect(shown!.body).not.toMatch(/€/);
    await h.channel("2026-10-14", "2026-10-15");
    // somebody who no longer sees bookings, and somebody who chose not to hear
    await role("cleaner");
    expect(await rings()).toEqual([]);
    expect(await why(h.MANAGER)).toEqual(["gone"]);
    await role("org_owner");
    await wants(h.MANAGER, { bookings: false });
    await h.channel("2026-10-16", "2026-10-17");
    expect(await rings()).toEqual([]);
    expect(await why(h.MANAGER)).toEqual(["off"]);
  });
});

describe("a guest who writes", () => {
  const inHouse = () => h.channel("2026-09-30", "2026-10-04");
  const later = () => h.channel("2026-10-20", "2026-10-24");
  const settings = (mode: "off" | "send" | "draft") =>
    h.autopilot((r) =>
      r.saveSettings(null, { ...DEFAULT_AUTOPILOT, mode, waitMinutes: 10 }, h.MANAGER),
    );
  const autopilot = () => runAutopilot({ ...h.messagingDeps(), mailer }, h.ORG);
  beforeEach(async () => {
    await settings("off");
    await hasPhone(h.MANAGER, "ana");
  });

  it("rings with their words, one conversation at a time, until somebody answered", async () => {
    const b = await later();
    await rings();
    const thread = await h.writes(b.remote, "Hello, is there a cot?", "airbnb");
    const [shown] = await rings();
    expect(shown).toMatchObject({
      title: expect.stringMatching(/^Clara Holm/) as string,
      body: "Hello, is there a cot?",
      page: `/inbox?view=all&thread=${thread}`,
      badge: "1",
    });
    // a second message right after the first does not ring again at once
    h.clock.advance({ seconds: 40 });
    await h.writes(b.remote, "And a high chair?", "airbnb");
    expect(await rings()).toEqual([]);
    h.clock.advance({ minutes: 2 });
    expect((await look()).map((s) => s.body)).toEqual(["And a high chair?"]);

    // somebody answers before the next one rings
    h.clock.advance({ minutes: 5 });
    await h.writes(b.remote, "Thank you for looking.", "airbnb");
    h.clock.advance({ minutes: 1 });
    await h.inbox((r) =>
      r.queueGuestMessage(thread, {
        authorType: "staff",
        authorId: RUI,
        body: "Both are there.",
        sentAt: nowIso(),
      }),
    );
    expect(await rings()).toEqual([]);
  });

  it("rings nobody when the autopilot has an answer, and at once when it has none", async () => {
    await settings("send");
    await h.run((tx) =>
      new DrizzleGuideRepository(tx, h.ORG).save(
        h.at.propertyId,
        "en",
        {
          published: true,
          sections: [
            { kind: "parking", body: "The car park next door costs €14 a day.", fields: {} },
          ],
        },
        h.MANAGER,
      ),
    );
    const b = await later();
    await rings();
    await h.writes(b.remote, "Where can we park the car?", "airbnb");
    // nothing has read it yet: the autopilot has the first word
    expect(await rings()).toEqual([]);
    expect(await why(h.MANAGER)).toEqual(["autopilot"]);
    await autopilot();
    h.clock.advance({ minutes: 1 });
    expect(await look()).toEqual([]);
    h.clock.advance({ minutes: 11 });
    await autopilot();
    expect(await look()).toEqual([]);
    expect(await why(h.MANAGER)).toEqual(["autopilot"]);

    await h.writes(b.remote, "Thanks!", "airbnb");
    await autopilot();
    expect(await look()).toEqual([]);
    expect(await why(h.MANAGER)).toEqual(["autopilot"]);

    h.clock.advance({ minutes: 5 });
    await h.writes(b.remote, "Can my brother's boat stay in the garden?", "airbnb");
    await autopilot();
    expect((await look()).map((s) => s.body)).toEqual([
      "Can my brother's boat stay in the garden?",
    ]);

    // it may only draft: a person is needed for the last step
    await settings("draft");
    const other = await h.channel("2026-10-26", "2026-10-28");
    await rings();
    await h.writes(other.remote, "Where can we park the car?", "airbnb");
    await autopilot();
    expect((await look()).map((s) => s.body)).toEqual([
      expect.stringMatching(/^Where can we park the car\?\nAn answer is ready/),
    ]);
  });

  it("still rings when a rule has sent its own message in the meantime (AUTO-3c)", async () => {
    const b = await later();
    await rings();
    const thread = await h.writes(b.remote, "Is there a cot?", "airbnb");
    const rule = await h.rule({ trigger: "checked_in", body: "Please check in online." });
    await h.inbox((r) =>
      r.queueGuestMessage(thread, {
        authorType: "automation",
        authorId: null,
        body: "Please check in online.",
        sentAt: nowIso(),
        automation: { ruleId: rule, version: 1, name: "Check-in" },
      }),
    );
    expect((await rings()).map((s) => s.body)).toEqual(["Is there a cot?"]);
  });

  it("rings after a while when the autopilot does not read", async () => {
    await settings("send");
    const b = await later();
    await rings();
    await h.writes(b.remote, "Can my brother's boat stay in the garden?", "airbnb");
    expect(await rings()).toEqual([]);
    await h.run((tx) =>
      tx.execute(
        sql`update message set created_at = ${nowIso()}::timestamptz - interval '4 minutes'`,
      ),
    );
    h.clock.advance({ minutes: 1 });
    expect(await look()).toHaveLength(1);
  });

  it("wakes somebody only when they are in the house or come today", async () => {
    const [here, coming] = [await inHouse(), await later()];
    await rings();
    h.clock.set("2026-10-02T01:00:00Z");
    await h.writes(coming.remote, "One more question about July.", "airbnb");
    expect(await rings()).toEqual([]);
    expect(await why(h.MANAGER)).toEqual(["quiet"]);
    await h.writes(here.remote, "Water comes through the ceiling!", "airbnb");
    expect((await rings()).map((s) => s.body)).toEqual(["Water comes through the ceiling!"]);
  });

  it("rings for whoever has the conversation, and for nobody else", async () => {
    await hasPhone(RUI, "rui");
    const b = await later();
    await rings();
    const thread = await h.writes(b.remote, "Hello?", "airbnb");
    await h.run((tx) =>
      tx.execute(sql`update message_thread set assignee_id = ${RUI} where id = ${thread}`),
    );
    expect((await rings()).map((s) => s.on)).toEqual(["rui"]);
  });

  it("keeps names and words off the locked screen of whoever wants that", async () => {
    await wants(h.MANAGER, { names: false });
    const b = await later();
    await rings();
    await h.writes(b.remote, "My number is +351 912 345 678", "airbnb");
    const [shown] = await rings();
    expect(shown!.title).toMatch(/^A guest wrote: Chiado Loft/);
    expect(JSON.stringify(shown)).not.toMatch(/Clara|912/);
  });

  it("asks to book: with the hour the channel stops waiting, at night only when that is the night", async () => {
    await h.run((tx) =>
      tx.execute(
        sql`update property set channex_property_id = ${h.at.propertyId} where id = ${h.at.propertyId}`,
      ),
    );
    const ask = async () => {
      h.fake.emitBookingRequest({
        propertyId: h.at.propertyId,
        kind: "reservation_request",
        checkIn: "2026-10-20",
        checkOut: "2026-10-23",
        guestName: "Rui",
      });
      const r = await syncRequests(h.messagingDeps(), {
        orgId: h.ORG,
        propertyId: h.at.propertyId,
      });
      expect(r.created).toBe(1);
    };
    await ask();
    const [shown] = await rings();
    expect(shown!.title).toMatch(/^Wants to book: Chiado Loft/);
    expect(shown!.body).toMatch(/Rui.*20–23 Oct.*3 nights.*\nAnswer by 2 Oct, 10:00\./s);
    expect(shown!.page).toBe("/reservations/requests");
    expect(await rings()).toEqual([]);

    h.clock.set("2026-10-02T01:00:00Z");
    await ask();
    expect(await rings()).toEqual([]);
    await h.run((tx) =>
      tx.execute(
        sql`update booking_request set respond_by = '2026-10-02T05:00:00Z' where state = 'open'`,
      ),
    );
    h.clock.set("2026-10-02T02:00:00Z");
    await h.run((tx) =>
      tx.execute(sql`update phone_notice set due_at = ${nowIso()} where state = 'waiting'`),
    );
    expect((await look()).map((s) => s.title.split(":")[0])).toEqual(["Wants to book"]);
  });
});

describe("a notice", () => {
  const notice = (more: Partial<Parameters<typeof notifyTeam>[3]> = {}) =>
    h.run((tx) =>
      notifyTeam(tx, h.ORG, nowIso(), {
        kind: "guest_reported_problem",
        to: h.MANAGER,
        propertyId: h.at.propertyId,
        params: { what: "Heating", urgency: "normal" },
        path: "/operations",
        dedupeKey: Id.next(),
        ...more,
      }),
    );

  it("rings beside its mail, in the same words, and also when no mail can be sent", async () => {
    await hasPhone(h.MANAGER, "ana");
    await notice();
    const [shown] = await rings();
    expect(mails).toHaveLength(1);
    expect(shown).toMatchObject({ on: "ana", page: "/operations" });
    expect(shown!.title + shown!.body).toMatch(/Heating/);
    mailIsDown = true;
    await notice();
    const events: DomainEvent[] = await h.work();
    await expect(
      deliverNotice(
        { ...deps(), mailer },
        events.find((e) => e.type.startsWith("notify."))!,
      ),
    ).rejects.toThrow(/503/);
    expect(await look()).toHaveLength(1);
  });

  it("waits for the morning unless it is urgent", async () => {
    await hasPhone(h.MANAGER, "ana");
    h.clock.set("2026-10-02T01:00:00Z");
    await notice();
    expect(await rings()).toEqual([]);
    await notice({ params: { what: "Water on the floor", urgency: "urgent" } });
    expect((await rings()).map((s) => s.title + s.body)).toEqual([
      expect.stringMatching(/Water on the floor/),
    ]);
  });

  it("reaches a cleaner without an account, a mail address or a password, on their own page", async () => {
    const cleaning = <T>(fn: (r: DrizzleCleaningRepository) => Promise<T>) =>
      h.run((tx) => fn(new DrizzleCleaningRepository(tx, h.ORG, h.crypto)));
    const rosa = await cleaning((r) =>
      r.create({
        name: "Rosa",
        email: null,
        phone: "351912345678",
        language: "pt",
        createdBy: h.MANAGER,
      }),
    );
    const device = await hasPhone(rosa, "rosa", { kind: "cleaner", browser: null });
    const token = await cleaning((r) => r.token(rosa));
    const job = () =>
      notice({ kind: "task_new", to: rosa, params: { date: "2026-10-03" }, path: "/cleaner" });
    await job();
    const [shown] = await rings();
    expect(mails).toHaveLength(0);
    expect(shown).toMatchObject({ on: "rosa", page: `/clean/${token!}` });
    expect(shown!.title + shown!.body).toMatch(/limpeza/i);
    // four at once are four, not the last of them
    for (let i = 0; i < 4; i++) await job();
    expect((await rings()).map((s) => s.title)).toEqual(["4 novidades"]);

    push.sent.length = 0;
    const tried = await h.run((tx) =>
      ringOnce(deps(), tx, h.ORG, { kind: "cleaner", id: rosa }, device),
    );
    expect(tried).toBe("sent");
    expect(push.sent[0]!.message.body).toContain("limpezas novas");

    // a new address: whoever holds the old one hears nothing any more
    await cleaning((r) => r.renewLink(rosa));
    await job();
    expect(await rings()).toEqual([]);
  });
});

describe("a phone", () => {
  it("that is gone is forgotten, one that is out of reach is tried again, a few times", async () => {
    await hasPhone(h.MANAGER, "old");
    await hasPhone(h.MANAGER, "new");
    push.answers.set("old", "gone");
    await h.channel("2026-10-05", "2026-10-06");
    expect((await rings()).map((s) => s.on)).toEqual(["new"]);
    expect(await phones((r) => r.devices(h.MANAGER))).toHaveLength(1);

    push.answers.set("new", "later");
    await h.channel("2026-10-07", "2026-10-08");
    let tries = 0;
    for (await rings(); tries < 12; tries++) {
      const [last] = await phones((r) => r.log(h.MANAGER, 1));
      if (last!.state !== "waiting") break;
      h.clock.advance({ minutes: 2 * (tries + 1) });
      await look();
    }
    expect(tries).toBeGreaterThan(2);
    expect(tries).toBeLessThan(8);
    expect(await why(h.MANAGER)).toEqual(["nowhere"]);
  });

  it("is silent while its owner is signed out, and belongs to whoever switches it on", async () => {
    await hasPhone(h.MANAGER, "shared");
    await h.run((tx) => silenceBrowser(tx, h.ORG, "b-shared", nowIso()));
    expect(await phones((r) => r.devices(h.MANAGER))).toEqual([]);
    await h.channel("2026-10-05", "2026-10-06");
    expect(await rings()).toEqual([]);

    // signed in again, the browser says that it is there: what happened since is no news
    h.clock.advance({ minutes: 1 });
    expect(await hasPhone(RUI, "shared", { again: true })).toBe("not on");
    expect(await hasPhone(h.MANAGER, "shared", { again: true })).not.toBe("not on");
    expect(await rings()).toEqual([]);
    await h.channel("2026-10-07", "2026-10-08");
    expect((await rings()).map((s) => s.title.split(":")[0])).toEqual(["New booking"]);

    await hasPhone(RUI, "shared");
    await h.channel("2026-10-09", "2026-10-10");
    expect((await rings()).map((s) => s.title.split(" :")[0])).toEqual(["Nouvelle réservation"]);
  });

  it("keeps ringing when its browser gets another address, and stays off when it was taken off", async () => {
    const first = await hasPhone(h.MANAGER, "one", { browser: "mine" });
    await hasPhone(h.MANAGER, "two", { browser: "mine", again: true });
    const [now, ...others] = await phones((r) => r.devices(h.MANAGER));
    expect(others).toEqual([]);
    expect(now!.id).not.toBe(first);
    await h.channel("2026-10-05", "2026-10-06");
    expect((await rings()).map((s) => s.on)).toEqual(["two"]);

    await phones((r) => r.forget(h.MANAGER, now!.id));
    expect(await hasPhone(h.MANAGER, "two", { browser: "mine", again: true })).toBe("not on");
    await h.channel("2026-10-07", "2026-10-08");
    expect(await rings()).toEqual([]);
  });

  it("forgets what it rang for after a month", async () => {
    await hasPhone(h.MANAGER, "ana");
    await h.channel("2026-10-05", "2026-10-06");
    await rings();
    expect(await phones((r) => r.log(h.MANAGER, 50))).not.toHaveLength(0);
    h.clock.set("2027-03-01T09:00:00Z");
    expect(await forgetOldRings(deps())).toBeGreaterThan(0);
    expect(await phones((r) => r.log(h.MANAGER, 50))).toHaveLength(0);
  });
});
