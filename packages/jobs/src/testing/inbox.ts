import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  Id,
  ingestProperty,
  type Crypto,
  type GuideSection,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type ThreadDetail,
  type Tx,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { createLogger } from "@pms/runtime";
import { answersFor, type ThreadAnswers } from "../answers.js";
import { recomputeAvailability } from "../availability.js";
import { syncThreads, type MessagingDeps } from "../messaging.js";

export const PARKING: GuideSection = {
  kind: "parking",
  body: "Garage under the house, space 4.",
  fields: {},
  sensitive: false,
};
export const WIFI: GuideSection = {
  kind: "wifi",
  body: "",
  fields: { name: "Alfama", password: "saudade" },
  sensitive: true,
};

interface GuestFile {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

/** One home in Lisbon with a guide, sold on Booking.com, whose guests write. */
export function inboxBench({ slug, seed, at }: { slug: string; seed: number; at: string }) {
  let handle!: DbHandle;
  const orgId = Id.next();
  const staff = { id: Id.next(), name: "Sam Staff" };
  const house = { id: "", roomTypeId: "", ratePlanId: "" };
  const clock = new FakeClock(at);
  const crypto: Crypto = {
    randomToken: () => randomBytes(8).toString("hex"),
    sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
    fingerprint: (x: string) => `f:${x}`,
    seal: async (p) => `s:${p}`,
    open: async (p) => p.slice(2),
  };
  const log = createLogger({ level: "silent", service: "test" });
  const fake = new FakeProvider({ seed, rules: [] });
  fake.nowSource = () => clock.now().toString();

  const now = () => clock.now().toString();
  const inOrg = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, orgId, fn);
  const repo = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
    inOrg((tx) => fn(new DrizzleMessagingRepository(tx, orgId, crypto)));
  const deps = (): MessagingDeps => ({ db: handle.db, provider: fake, clock, crypto, log });
  const guide = (sections: GuideSection[], locale = "en") =>
    inOrg((tx) =>
      new DrizzleGuideRepository(tx, orgId).save(
        house.id,
        locale,
        { published: true, sections },
        null,
      ),
    );

  /** A home of this company. */
  async function place(title: string): Promise<typeof house> {
    const actor = { type: "system", id: "t" } as const;
    const created = await withTenant(handle.db, { orgId, actor }, (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, orgId),
          ...{ clock, orgId, horizonDays: 90 },
          webhookCredentials: async () => ({ token: `${slug}-${title}`, secretSealed: "s:x" }),
        },
        { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
    );
    if (!created.ok) throw created.error;
    const { property, roomTypes, ratePlans } = created.value;
    return { id: property.id, roomTypeId: roomTypes[0]!.id, ratePlanId: ratePlans[0]!.id };
  }

  async function open(): Promise<void> {
    handle = await createTestDb();
    await withoutTenant(handle.db, async (tx) => {
      await tx.insert(schema.organization).values({
        ...{ id: orgId, name: "O", slug, country: "PT", defaultCurrency: "EUR" },
      });
      await tx.insert(schema.user).values({
        ...{ ...staff, email: "staff@example.com", passwordHash: "x", locale: "en" },
      });
    });
    Object.assign(house, await place("Alfama Loft"));
    await inOrg(async (tx) => {
      await tx.update(schema.property).set({ state: "live", channexPropertyId: house.id });
      await tx.execute(sql`update room_type set max_occupancy = 4 where id = ${house.roomTypeId}`);
    });
    await guide([PARKING, WIFI]);
  }

  /** A stay sold on Booking.com, on the calendar. Returns the provider's booking id. */
  async function sell(from: string, to: string): Promise<string> {
    const days: Record<string, number> = {};
    for (let d = Date.parse(from); d < Date.parse(to); d += 86_400_000)
      days[new Date(d).toISOString().slice(0, 10)] = 10000;
    fake.emitBooking({
      ...{ propertyId: house.id, roomTypeId: house.roomTypeId, ratePlanId: house.ratePlanId },
      ...{ arrivalDate: from, departureDate: to, days },
    });
    await ingestProperty(
      {
        ...{ provider: fake, clock, orgId, log },
        repo: new BookingRepositoryPerCall(handle.db, orgId, crypto),
      },
      house.id,
      { dedupeKey: `t:${from}:${to}`, requestId: "t" },
    );
    await inOrg((tx) =>
      recomputeAvailability(
        ...([tx, orgId, house.roomTypeId, from, to] as const),
        ...([clock.now().epochMilliseconds, "test"] as const),
      ),
    );
    return fake.ledger.emitted.at(-1)!.bookingId;
  }

  /** The guest of a stay writes, and we read it. Returns the conversation. */
  async function guestWrites(
    bookingId: string,
    body: string,
    guestName = "Ana Guest",
    files: GuestFile[] = [],
  ): Promise<string> {
    const about = { propertyId: house.id, bookingId, guestName, guestLanguage: "en" };
    fake.emitGuestMessage({ ...about, body, files });
    await syncThreads(deps(), { orgId, propertyId: house.id });
    const [t] = await inOrg((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select t.id from message_thread t join booking b on b.id = t.booking_id where b.channex_booking_id = ${bookingId}`,
      ),
    );
    return t!.id;
  }

  const detail = async (threadId: string): Promise<ThreadDetail> =>
    (await repo((r) => r.detail(threadId, now())))!;
  const answers = (threadId: string, reader?: string): Promise<ThreadAnswers> =>
    inOrg(async (tx) =>
      answersFor({ tx, orgId, crypto, clock }, await detail(threadId), reader ?? null),
    );
  const reply = (threadId: string, body: string) =>
    repo((r) =>
      r.queueGuestMessage(threadId, {
        ...{ authorType: "staff", authorId: staff.id, body, sentAt: now() },
      }),
    );

  return {
    ...{ orgId, staff, house, clock, crypto, fake, log },
    ...{ now, inOrg, repo, deps, guide, detail, answers, reply, sell, guestWrites },
    ...{ open, place },
    close: () => handle.close(),
    db: () => handle.db,
  };
}
