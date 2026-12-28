import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, type Brief, type BriefSetting, type Mailer } from "@pms/core";
import {
  DrizzleBriefRepository,
  DrizzleCleaningRepository,
  schema,
  sql,
  withoutTenant,
} from "@pms/db";
import { renderMail } from "@pms/runtime";
import { briefFor, newSince, sendBriefs } from "./brief.js";
import { setHomeCleaning } from "./cleaning.js";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { syncRequests } from "./messaging.js";
import { deliverNotice } from "./notifications.js";

/**
 * The morning brief (spec 11 §11.2a): whose morning it is, what stands in it, what is left out
 * for somebody who may not see it, and the days on which nothing comes.
 */
let h: TestHouse;
const mails: Parameters<Mailer["send"]>[0][] = [];
const mailer: Mailer = { send: async (m) => void mails.push(m) };

const repo = <T>(fn: (r: DrizzleBriefRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzleBriefRepository(tx, h.ORG)));
const seven: BriefSetting = {
  enabled: true,
  hour: 7,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  timezone: "Europe/Lisbon",
};
const tick = () => sendBriefs({ ...h.deps(), db: h.handle.db, log: h.log });
const post = async () => {
  mails.length = 0;
  const deps = { ...h.deps(), db: h.handle.db, log: h.log, mailer };
  for (const e of await h.work()) if (e.type.startsWith("notify.")) await deliverNotice(deps, e);
  return mails.filter((m) => m.template === "morning_brief");
};
const role = (roleKey: string) =>
  h.run((tx) =>
    tx.execute(sql`update "grant" set role_key = ${roleKey} where subject_id = ${h.MANAGER}`),
  );
const made = async (day: string, since = `${day}T00:00:00Z`): Promise<Brief> =>
  (await h.run((tx) =>
    briefFor(h.deps(), tx, h.ORG, { userId: h.MANAGER, day, since, timezone: "Europe/Lisbon" }),
  ))!;

beforeAll(async () => {
  h = await openTestHouse("brief");
  await withoutTenant(h.handle.db, async (tx) => {
    await tx.insert(schema.orgMembership).values({ userId: h.MANAGER, orgId: h.ORG });
    await tx.insert(schema.grant).values({
      id: Id.next(),
      orgId: h.ORG,
      subjectType: "user",
      subjectId: h.MANAGER,
      roleKey: "org_owner",
      scopeType: "organization",
      scopeId: h.ORG,
      createdBy: h.MANAGER,
    });
  });
  await h.newListing({ address: { street: "Rua Garrett 12", city: "Lisboa", country: "PT" } });
});
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  await role("org_owner");
  await repo((r) => r.save(h.MANAGER, seven));
  await post();
});
afterAll(() => h.close());

describe("the morning brief", () => {
  it("comes once, at the hour, and not on a day with nothing in it", async () => {
    // nobody comes, goes or waits on the second of October
    h.clock.set("2026-10-02T06:00:00Z");
    expect(await tick()).toEqual({ sent: 0, quiet: 1 });
    expect(await tick()).toEqual({ sent: 0, quiet: 0 });
    expect(await post()).toEqual([]);

    await h.direct("2026-10-05", "2026-10-08", { adults: 2, children: 1 });
    await post();
    h.clock.set("2026-10-05T05:45:00Z");
    expect(await tick()).toEqual({ sent: 0, quiet: 0 });
    h.clock.set("2026-10-05T06:00:00Z");
    expect(await tick()).toEqual({ sent: 1, quiet: 0 });
    expect(await tick()).toEqual({ sent: 0, quiet: 0 });
    const [mail, ...others] = await post();
    expect(others).toEqual([]);
    expect(mail).toMatchObject({ to: "ana@example.com", locale: "en" });
    const read = renderMail(mail!, "https://pms.example");
    // the stay is in the book since the first: the last brief was made on the second
    expect(read.subject).toBe("Today: 1 arrival");
    expect(read.text.replace(/[\u2068\u2069]/g, "")).toContain(
      "- Chiado Loft 1\n  3 guests · 3 nights · Direct · €300 still to pay",
    );
    expect(read.html).toContain('href="https://pms.example/reservations/');
    expect(read.text).toContain("https://pms.example/brief");
    // never who it is: a mail is read by whoever holds the phone
    expect(read.text + read.html).not.toMatch(/Marta|Reis/);

    // a mail that could not go out this morning is no use in the evening
    h.clock.set("2026-10-06T06:00:00Z");
    await h.direct("2026-10-10", "2026-10-11");
    expect(await tick()).toEqual({ sent: 1, quiet: 0 });
    h.clock.set("2026-10-06T13:00:00Z");
    expect(await post()).toEqual([]);
  });

  it("says who comes and goes, who cleans, what is new and what was called off", async () => {
    h.clock.set("2026-10-11T09:00:00Z");
    await h.newListing({ address: { street: "Rua do Carmo 4", city: "Lisboa", country: "PT" } });
    const home = "Chiado Loft 2";
    await h.direct("2026-10-13", "2026-10-15", { code: false });
    const off = await h.direct("2026-10-20", "2026-10-22", { code: false });
    const day = "2026-10-15";
    // nobody here gives cleans to anybody: that one has no name is no news
    expect((await made(day, "2026-10-12T00:00:00Z")).cleans).toMatchObject([
      { home, from: "11:00", to: null, by: null, asked: false },
    ]);
    expect((await made(day)).needs).toEqual([]);

    const rosa = await h.run((tx) =>
      new DrizzleCleaningRepository(tx, h.ORG, h.crypto).create({
        name: "Rosa",
        email: null,
        phone: null,
        language: "pt",
        createdBy: null,
      }),
    );
    h.clock.set("2026-10-14T09:00:00Z");
    const { id } = await h.channel("2026-10-15", "2026-10-18", "BookingCom");
    await h.change(off, {
      status: "cancelled",
      arrivalDate: "2026-10-20",
      departureDate: "2026-10-22",
    });
    await h.work();
    await h.run((tx) =>
      setHomeCleaning(h.deps(), tx, h.ORG, {
        propertyId: h.at.propertyId,
        assigneeId: rosa,
        access: null,
        by: h.MANAGER,
      }),
    );
    const b = await made(day, "2026-10-14T06:00:00Z");
    expect(b.arrivals).toMatchObject([
      { home, guests: 2, nights: 3, channel: "BookingCom", path: `/reservations/${id}` },
    ]);
    expect(b.departures).toMatchObject([{ home, at: "11:00", dueMinor: 20_000 }]);
    expect(b.cleans).toMatchObject([{ home, from: "11:00", to: "14:30", by: "Rosa", asked: true }]);
    expect(b.booked.map((x) => [x.arrival, x.cancelled])).toEqual([
      ["2026-10-15", false],
      ["2026-10-20", true],
    ]);
    expect(b.since).toBe("2026-10-14");

    // the clean of the next guests has nobody: it is said the day before, and on the day
    const other = await h.newListing();
    await h.direct("2026-10-14", "2026-10-16", { code: false });
    expect((await made(day)).needs).toMatchObject([
      { kind: "clean", n: 1, home: "Chiado Loft 3", day: "2026-10-16" },
    ]);
    expect(other.propertyId).not.toBe("");
  });

  it("names the booking request that Airbnb drops first, and until when on the reader's clock", async () => {
    const day = "2026-10-08";
    await h.newListing({ timezone: "Europe/Madrid" });
    const { propertyId } = h.at;
    await h.run((tx) =>
      tx.execute(
        sql`update property set channex_property_id = ${propertyId} where id = ${propertyId}`,
      ),
    );
    h.clock.set("2026-10-07T17:40:00Z");
    h.fake.emitBookingRequest({
      propertyId,
      kind: "reservation_request",
      checkIn: "2026-11-20",
      checkOut: "2026-11-23",
      guestName: "Johanna Berg",
    });
    await syncRequests(h.messagingDeps(), { orgId: h.ORG, propertyId });
    h.clock.set("2026-10-08T06:00:00Z");
    const { needs } = await made(day);
    // 17:40 in UTC is 18:40 for a reader in Lisbon, wherever the home is
    expect(needs[0]).toMatchObject({ kind: "request", n: 1, day, at: "18:40" });
    expect(JSON.stringify(needs)).not.toContain("Johanna");
    // finance reads the same request and cannot answer it: that is not theirs to be reminded of
    await role("finance");
    expect((await made(day)).needs.map((n) => n.kind)).not.toContain("request");
    await role("org_owner");
    h.clock.set("2026-10-08T17:41:00Z");
    expect((await made(day)).needs.map((n) => n.kind)).not.toContain("request");
  });

  it("tells nobody what they may not see, and nothing at all to somebody who has left", async () => {
    const day = "2026-10-15";
    const all = await made(day);
    expect(all.departures[0]!.dueMinor).toBeGreaterThan(0);
    // the front desk sees who comes, and no bills
    await role("ops_coordinator");
    const less = await made(day);
    expect(less.departures.map((d) => [d.home, d.dueMinor])).toEqual([["Chiado Loft 2", 0]]);
    expect(less.booked.every((x) => x.totalMinor === null)).toBe(true);

    await role("cleaner");
    h.clock.set("2026-10-15T06:00:00Z");
    expect(await tick()).toEqual({ sent: 0, quiet: 1 });
    expect(await post()).toEqual([]);
  });

  it("looks back to the last one, so that a weekend off hides nothing", async () => {
    const reader = { hour: 7, timezone: "Europe/Lisbon" };
    h.clock.set("2026-10-12T06:00:00Z");
    expect(newSince({ ...reader, madeFor: null }, h.clock)).toBe("2026-10-11T06:00:00Z");
    expect(newSince({ ...reader, madeFor: "2026-10-11" }, h.clock)).toBe("2026-10-11T06:00:00Z");
    // Friday to Monday
    expect(newSince({ ...reader, madeFor: "2026-10-09" }, h.clock)).toBe("2026-10-09T06:00:00Z");
    // somebody who switched it off for a month does not get the month
    expect(newSince({ ...reader, madeFor: "2026-08-01" }, h.clock)).toBe("2026-10-05T06:00:00Z");
  });
});
