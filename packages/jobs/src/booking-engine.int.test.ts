import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProperty, FakeClock, FakePaymentProvider, Id, type DomainEvent } from "@pms/core";
import { columnsWith, createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  DrizzleBookingEngineRepository,
  DrizzleChannelMarkupRepository,
  DrizzleChannelRepository,
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  DrizzleAccessRepository,
} from "@pms/db";
import { createCrypto, createLogger, DEV_MASTER_KEY } from "@pms/runtime";
import {
  createHold,
  enableDirectChannel,
  guestCancel,
  guestMessage,
  guestPortal,
  saveHoldGuest,
  searchPortfolio,
  searchProperty,
  sendAbandonmentMails,
  type EngineDeps,
} from "./booking-engine.js";
import { confirmBooking, expireHolds } from "./checkout.js";
import { sweepPayments } from "./payments-sweep.js";
import { refundAsked } from "./refunds.js";
import { HostedPayments } from "./testing/hosted-payments.js";

/**
 * M7 exit (spec 15, spec 10): a hold takes the room out of availability for every
 * channel (BE-5) and gives it back on expiry; the confirm step is idempotent (BE-6);
 * a declined card keeps the hold; a confirmed direct booking is a booking like any
 * other, with a folio, a door code, a portal session and a confirmation mail
 * carrying the .ics (BE-7); the portal reveals the code only inside the window,
 * takes a guest message into the direct thread and cancels under the policy.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-05-03T09:00:00Z");
const crypto = createCrypto(DEV_MASTER_KEY);
const payments = new FakePaymentProvider();
const mails: Array<{ to: string; template: string; params: Record<string, string> }> = [];
let deps: EngineDeps;
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
const run = <T>(fn: (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) => Promise<T>) =>
  asSystem(handle.db, ORG, fn);
const availability = async (date: string): Promise<number> => {
  const [r] = await run((tx) =>
    rawRows<{ available: number }>(
      tx,
      sql`select available from availability_day where room_type_id = ${roomTypeId} and date = ${date}`,
    ),
  );
  return Number(r?.available ?? -1);
};
const guest = {
  name: "Ana",
  surname: "Silva",
  email: "ana@example.com",
  phone: null,
  language: "pt",
  requests: "A cot for the baby, please",
};
const holdInput = (arrival: string, departure: string) => ({
  propertyId,
  roomTypeId,
  ratePlanId,
  arrivalDate: arrival,
  departureDate: departure,
  adults: 2,
  children: 0,
  childAges: [],
  extras: [],
  promoCode: null,
  locale: "en",
});

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log,
    mailer: {
      send: async (m) => {
        mails.push(m);
      },
    },
    payments,
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-be", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 60,
          webhookCredentials: async () => ({ token: "tok-be", secretSealed: "s:x" }),
        },
        { title: "Douro Flat", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  await run((tx) => tx.update(schema.property).set({ state: "live" }));
  await run((tx) =>
    new DrizzleBookingEngineRepository(tx, ORG, crypto).saveSettings(propertyId, {
      guarantee: { kind: "prepay" },
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: 7 },
      accessRevealHours: 24,
      abandonmentEmails: true,
    }),
  );
  await run((tx) =>
    new DrizzleAccessRepository(tx, ORG, crypto).saveWays(
      propertyId,
      [
        {
          unitId: null,
          way: "per_guest",
          opens: "door",
          code: null,
          digits: 5,
          setter: "office",
          notes: { en: "Lift the cover first.", pt: "Levante a tampa primeiro." },
          mainLocale: "en",
          staffNote: null,
        },
      ],
      clock.now().toString(),
    ),
  );
});
afterAll(() => handle.close());

describe("holds (BE-5)", () => {
  it("the direct channel is a ChannelConnection; a hold decrements availability_day and expiry restores it", async () => {
    const connectionId = await run((tx) => enableDirectChannel(deps, tx, ORG, propertyId, true));
    const [conn] = await run((tx) =>
      rawRows<{ adapter_code: string; state: string }>(
        tx,
        sql`select adapter_code, state from channel_connection where id = ${connectionId}`,
      ),
    );
    expect(conn).toEqual({ adapter_code: "direct", state: "active" });
    const search = await run((tx) =>
      searchProperty(deps, tx, ORG, propertyId, {
        arrivalDate: "2026-05-10",
        departureDate: "2026-05-12",
        adults: 2,
        children: 0,
      }),
    );
    expect(search.offers).toHaveLength(1);
    expect(search.offers[0]!.available).toBe(1);
    expect(await availability("2026-05-10")).toBe(1);
    const hold = await run((tx) =>
      createHold(deps, tx, ORG, holdInput("2026-05-10", "2026-05-12")),
    );
    expect(hold.quote.nights).toBe(2);
    expect(hold.quote.cityTaxMinor).toBe(2 * 2 * 200);
    expect(hold.quote.dueNowMinor).toBe(hold.quote.totalMinor);
    expect(await availability("2026-05-10")).toBe(0);
    expect(await availability("2026-05-11")).toBe(0);
    expect(await availability("2026-05-12")).toBe(1);
    // the same dates are gone for the next guest, on every channel
    await expect(
      run((tx) => createHold(deps, tx, ORG, holdInput("2026-05-11", "2026-05-13"))),
    ).rejects.toThrow(/no longer available/);
    clock.advance({ minutes: 16 });
    expect(await expireHolds(deps)).toBe(1);
    expect(await availability("2026-05-10")).toBe(1);
    const [row] = await run((tx) =>
      rawRows<{ state: string }>(tx, sql`select state from booking_hold where id = ${hold.holdId}`),
    );
    expect(row?.state).toBe("expired");
  });

  it("offers the nearest free dates when the ones asked for are taken, and never a day that is over", async () => {
    const hold = await run((tx) =>
      createHold(deps, tx, ORG, holdInput("2026-05-12", "2026-05-14")),
    );
    const q = { arrivalDate: "2026-05-11", departureDate: "2026-05-14", adults: 2, children: 0 };
    const search = await run((tx) => searchProperty(deps, tx, ORG, propertyId, q));
    expect(search.offers).toEqual([]);
    expect(search.others.map((o) => [o.how, o.arrivalDate, o.departureDate])).toEqual([
      ["shorter", "2026-05-11", "2026-05-12"],
      ["earlier", "2026-05-09", "2026-05-12"],
      ["later", "2026-05-14", "2026-05-17"],
    ]);
    // the price is the whole price of those nights: the city tax is in it
    const earlier = search.others[1]!;
    expect(earlier.quote.nights).toBe(3);
    expect(earlier.quote.cityTaxMinor).toBe(3 * 2 * 200);
    // the list of places does the same when nothing at all is free
    const [card] = await run((tx) => searchPortfolio(deps, tx, ORG, q));
    expect(card).toMatchObject({
      property: { id: propertyId },
      instead: { arrivalDate: "2026-05-09", departureDate: "2026-05-12" },
      quote: { totalMinor: earlier.quote.totalMinor },
    });
    clock.advance({ minutes: 16 });
    await expireHolds(deps);

    const gone = { ...q, arrivalDate: "2026-05-02", departureDate: "2026-05-05" };
    expect((await run((tx) => searchProperty(deps, tx, ORG, propertyId, gone))).offers).toEqual([]);
    await expect(
      run((tx) => createHold(deps, tx, ORG, holdInput("2026-05-02", "2026-05-05"))),
    ).rejects.toThrow();
    expect(hold.holdId).toBeTruthy();
  });

  it("abandonment mails go once, only with consent and only where enabled", async () => {
    const hold = await run((tx) =>
      createHold(deps, tx, ORG, holdInput("2026-05-20", "2026-05-21")),
    );
    await run((tx) => saveHoldGuest(deps, tx, ORG, hold.holdId, guest, true));
    clock.advance({ minutes: 16 });
    await expireHolds(deps);
    expect(await sendAbandonmentMails(deps, ORG)).toBe(1);
    expect(await sendAbandonmentMails(deps, ORG)).toBe(0);
    expect(mails.filter((m) => m.template === "booking_abandoned")).toHaveLength(1);
  });
});

describe("confirm (BE-6, BE-7)", () => {
  let holdId: string;
  let bookingId: string;
  it("a declined card keeps the hold and reports why", async () => {
    const hold = await run((tx) =>
      createHold(deps, tx, ORG, holdInput("2026-05-10", "2026-05-12")),
    );
    holdId = hold.holdId;
    await run((tx) => saveHoldGuest(deps, tx, ORG, holdId, guest, false));
    const r = await confirmBooking(deps, ORG, { holdId, paymentMethodToken: "tok_decline" }, run);
    expect(r.state).toBe("declined");
    expect(await availability("2026-05-10")).toBe(0);
  });

  it("3-D Secure round-trips through requires_action and then confirms", async () => {
    const first = await confirmBooking(deps, ORG, { holdId, paymentMethodToken: "tok_3ds" }, run);
    expect(first.state).toBe("requires_action");
    const second = await confirmBooking(deps, ORG, { holdId, paymentMethodToken: null }, run);
    expect(second.state).toBe("confirmed");
    if (second.state !== "confirmed") throw new Error("unreachable");
    bookingId = second.bookingId;
    expect(second.portalToken).toBeTruthy();
  });

  it("a second confirm returns the same booking, availability is unchanged", async () => {
    const again = await confirmBooking(deps, ORG, { holdId, paymentMethodToken: "tok_visa" }, run);
    expect(again.state).toBe("confirmed");
    if (again.state !== "confirmed") throw new Error("unreachable");
    expect(again.bookingId).toBe(bookingId);
    const [n] = await run((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from booking where property_id = ${propertyId}`,
      ),
    );
    expect(n?.n).toBe(1);
    expect(await availability("2026-05-10")).toBe(0);
    expect(await availability("2026-05-11")).toBe(0);
  });

  it("charges nobody for a room that is gone, and lets whoever is only late have it", async () => {
    const start = clock.now().toString();
    const typing = async (arrival: string, departure: string) => {
      const { holdId: id } = await run((tx) =>
        createHold(deps, tx, ORG, holdInput(arrival, departure)),
      );
      await run((tx) => saveHoldGuest(deps, tx, ORG, id, guest, false));
      return id;
    };
    const pay = (id: string, token: string | null) =>
      confirmBooking(deps, ORG, { holdId: id, paymentMethodToken: token }, run);
    const engine = <T>(work: (repo: DrizzleBookingEngineRepository) => Promise<T>) =>
      run((tx) => work(new DrizzleBookingEngineRepository(tx, ORG, crypto)));
    try {
      const gone = await typing("2026-05-24", "2026-05-26");
      const late = await typing("2026-05-27", "2026-05-29");
      clock.advance({ minutes: 16 });
      const looked = await engine((repo) => repo.expiredHolds(clock.now().toString()));
      expect(looked.map((h) => h.id).sort()).toEqual([gone, late].sort());

      // both ran out of time. Of the first one's nights the owner has taken one meanwhile
      await run((tx) =>
        tx.insert(schema.unitBlock).values({
          id: Id.next(),
          orgId: ORG,
          propertyId,
          roomTypeId,
          dateFrom: "2026-05-25",
          dateTo: "2026-05-26",
          reason: "owner_stay",
        }),
      );
      const charged = payments.intents.size;
      await expect(pay(gone, "tok_visa")).rejects.toMatchObject({ code: "hold_gone" });
      expect(payments.intents.size).toBe(charged);

      // nobody came for the other's: it is still theirs, also while their bank asks them, and a
      // sweep that had looked just before does not take it away
      expect(await pay(late, "tok_3ds")).toMatchObject({ state: "requires_action" });
      expect(await engine((repo) => repo.expireHold(late, clock.now().toString()))).toBe(false);
      expect(await expireHolds(deps)).toBe(1);
      expect([await availability("2026-05-24"), await availability("2026-05-25")]).toEqual([1, 0]);
      expect(await availability("2026-05-27")).toBe(0);
      expect(await pay(late, null)).toMatchObject({ state: "confirmed" });
      expect(await availability("2026-05-27")).toBe(0);
    } finally {
      clock.set(start);
    }
  });

  it("the booking has a folio with the city tax and the captured payment, a door code and a direct thread; the mail carries the .ics", async () => {
    const [b] = await run((tx) =>
      rawRows<{ ota_name: string; status: string; total: number }>(
        tx,
        sql`select ota_name, status, total_amount_minor as total from booking where id = ${bookingId}`,
      ),
    );
    expect(b?.ota_name).toBe("direct");
    expect(b?.status).toBe("new");
    // what they asked for stands on the reservation, where whoever prepares the place looks (BK-12)
    const detail = await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).detail(bookingId),
    );
    expect(detail?.wishes).toEqual({ booking: ["A cot for the baby, please"], form: [] });
    const lines = await run((tx) =>
      rawRows<{ kind: string; amount_minor: number }>(
        tx,
        sql`select fl.kind, fl.amount_minor from folio_line fl join folio f on f.id = fl.folio_id where f.booking_id = ${bookingId} order by fl.kind`,
      ),
    );
    expect(lines.map((l) => l.kind)).toContain("tourist_tax");
    const [pay] = await run((tx) =>
      rawRows<{ state: string; amount_minor: number; provider_ref: string }>(
        tx,
        sql`select p.state, p.amount_minor, p.provider_ref from payment p join folio f on f.id = p.folio_id where f.booking_id = ${bookingId}`,
      ),
    );
    expect(pay?.state).toBe("captured");
    expect(pay?.provider_ref).toMatch(/^pi_fake_/);
    const [cred] = await run((tx) =>
      rawRows<{ opens: string; made_by: string; sealed: string; set: boolean; gone: boolean }>(
        tx,
        sql`select opens, made_by, value_enc as sealed, set_at is not null as set, revoked_at is not null as gone from access_credential where booking_id = ${bookingId}`,
      ),
    );
    expect(cred).toMatchObject({ opens: "door", made_by: "guest", set: false, gone: false });
    expect(await crypto.open(cred!.sealed)).toMatch(/^[1-9]{5}$/);
    const [thread] = await run((tx) =>
      rawRows<{ provider: string }>(
        tx,
        sql`select provider from message_thread where booking_id = ${bookingId}`,
      ),
    );
    expect(thread?.provider).toBe("direct");
    const mail = mails.find((m) => m.template === "booking_confirmation");
    expect(mail?.to).toBe("ana@example.com");
    expect(mail?.params.ics).toContain("BEGIN:VEVENT");
    expect(mail?.params.ics).toContain("DTSTART:20260510T");
    expect(mail?.params.portalUrl).toMatch(/^https:\/\/pms\.example\/guest\?token=/);
    const audit = await run((tx) =>
      rawRows<{ action: string; actor_type: string }>(
        tx,
        sql`select action, actor->>'type' as actor_type from audit_log where org_id = ${ORG} and actor->>'type' = 'guest' order by seq`,
      ),
    );
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["booking_engine:hold", "booking:create"]),
    );
  });

  it("shows the guest guide in their language, holding the Wi-Fi back until the access window (spec 10 §10.6b)", async () => {
    const guideRepo = (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) =>
      new DrizzleGuideRepository(tx, ORG);
    await run(async (tx) => {
      await guideRepo(tx).save(
        propertyId,
        "en",
        {
          sections: [
            { kind: "wifi", body: "", fields: { name: "Loft-Guest", password: "tejo2026" } },
            { kind: "parking", body: "Space 4, under the block." },
          ],
        },
        null,
      );
      await guideRepo(tx).save(
        propertyId,
        "pt",
        { sections: [{ kind: "parking", body: "Lugar 4, na garagem." }] },
        null,
      );
    });

    // GUIDE-1: nothing is published yet, so the portal shows no guide at all
    expect((await run((tx) => guestPortal(deps, tx, ORG, bookingId)))?.guide).toEqual([]);

    await run((tx) => guideRepo(tx).setPublished(propertyId, "en", true));
    // GUIDE-2: the code is still hidden, so the Wi-Fi is too — the parking is not
    const closed = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(closed?.access.state).toBe("hidden");
    expect(closed?.guide.map((g) => g.kind)).toEqual(["parking"]);

    // the guest booked in Portuguese: once a pt guide is published, that is the one they read
    await run((tx) => guideRepo(tx).setPublished(propertyId, "pt", true));
    const pt = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(pt?.guide.find((g) => g.kind === "parking")?.body).toBe("Lugar 4, na garagem.");
    // but whoever opens the page on a device that asks for English reads English
    const en = await run((tx) => guestPortal(deps, tx, ORG, bookingId, ["de", "en", "pt"]));
    expect(en?.guide.find((g) => g.kind === "parking")?.body).not.toBe("Lugar 4, na garagem.");

    // inside the window the Wi-Fi is told; the code as soon as the door knows it
    clock.set("2026-05-09T15:00:00Z");
    await run((tx) => guideRepo(tx).setPublished(propertyId, "pt", false));
    const open = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(open?.access).toEqual({
      state: "waiting",
      met: false,
      opensAt: "2026-05-09T13:00:00.000Z",
    });
    expect(open?.guide.find((g) => g.kind === "wifi")?.fields).toEqual({
      name: "Loft-Guest",
      password: "tejo2026",
    });
    clock.set("2026-05-03T09:00:00Z");
    await run((tx) => guideRepo(tx).setPublished(propertyId, "en", false));
  });

  it("the portal hides the code until the window, takes a message into the inbox and cancels under the policy with a refund", async () => {
    const before = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(before?.access.state).toBe("hidden");
    expect(before?.folio.balanceMinor).toBe(0);
    expect(before?.cancellation.allowed).toBe(true);
    expect(before?.cancellation.feeNowMinor).toBe(0);
    await run((tx) => guestMessage(deps, tx, ORG, bookingId, "What time can we arrive?"));
    const after = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(after?.messages.map((m) => m.direction)).toEqual(["inbound"]);
    const [t] = await run((tx) =>
      rawRows<{ unread_count: number }>(
        tx,
        sql`select unread_count from message_thread where booking_id = ${bookingId}`,
      ),
    );
    expect(t?.unread_count).toBe(1);
    // an answer that waits for its hour is not on their page before it has left
    const talk = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
      run((tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));
    const thread = await talk((r) => r.threadForBooking(bookingId));
    const waits = await talk((r) =>
      r.queueGuestMessage(thread!.id, {
        ...{ authorType: "staff", authorId: null, body: "From two in the afternoon." },
        ...{ sentAt: clock.now().toString(), scheduledFor: "2026-05-05T08:00:00Z" },
      }),
    );
    const read = async () =>
      (await run((tx) => guestPortal(deps, tx, ORG, bookingId)))!.messages.map((m) => m.body);
    expect(await read()).toEqual(["What time can we arrive?"]);
    await talk((r) => r.sendScheduledNow(waits, clock.now().toString()));
    expect(await read()).toContain("From two in the afternoon.");
    const access = <T>(fn: (r: DrizzleAccessRepository) => Promise<T>) =>
      run((tx) => fn(new DrizzleAccessRepository(tx, ORG, crypto)));
    const [code] = await access((r) => r.ofStay(bookingId));
    expect(code).toMatchObject({ due: "code", told: false });
    await access((r) => r.markSet(code!.id, clock.now().toString()));
    // on the door already, and still too early to tell
    expect((await run((tx) => guestPortal(deps, tx, ORG, bookingId)))?.access.state).toBe("hidden");
    // the day before arrival at 16:00 local: 23 h before check-in, inside the 24 h window
    clock.set("2026-05-09T15:00:00Z");
    const open = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(open?.access).toEqual({
      state: "revealed",
      met: false,
      codes: [{ code: (await access((r) => r.codeOf(code!.id)))!.code, opens: "door", room: null }],
      note: "Levante a tampa primeiro.",
      foreign: false,
      validFrom: "2026-05-10T13:00:00.000Z",
      validTo: "2026-05-12T11:00:00.000Z",
    });
    expect((await access((r) => r.ofStay(bookingId)))[0]).toMatchObject({ due: null, told: true });
    clock.set("2026-05-04T09:00:00Z");
    const cancel = await run((tx) => guestCancel(deps, tx, ORG, bookingId));
    expect(cancel.feeMinor).toBe(0);
    // everything the card paid goes back: room nights plus the city tax
    expect(cancel.backMinor).toBe(before!.totalMinor + 800);
    const asked: DomainEvent[] = [];
    await withoutTenant(handle.db, (tx) =>
      drainOutbox(tx, { publish: async (e) => void asked.push(e) }, 1_000),
    );
    for (const e of asked.filter((x) => x.type === "payment.refund")) await refundAsked(deps, e);
    expect(payments.refunds).toHaveLength(1);
    expect(await availability("2026-05-10")).toBe(1);
    // GUIDE-2: with the booking goes everything that says how to get in, the open parts of the
    // guide and the house manual as well: that is where hosts write the code of a key box
    await run((tx) => new DrizzleGuideRepository(tx, ORG).setPublished(propertyId, "en", true));
    await run((tx) =>
      tx.execute(
        sql`update booking_engine_settings set house_manual = 'Key box: 4711' where property_id = ${propertyId}`,
      ),
    );
    const gone = await run((tx) => guestPortal(deps, tx, ORG, bookingId));
    expect(gone?.status).toBe("cancelled");
    expect(gone?.cancellation.allowed).toBe(false);
    expect(gone?.access).toEqual({ state: "over", off: true });
    expect(gone?.guide).toEqual([]);
    expect(gone?.property.houseManual).toBeNull();
  });
});

describe("storefront card (spec 10 §10.3)", () => {
  it("says who a place sleeps, its visible reviews and the channels it is listed on with their markup", async () => {
    await run((tx) => enableDirectChannel(deps, tx, ORG, propertyId, true));
    const card = async () =>
      (
        await run((tx) =>
          new DrizzleBookingEngineRepository(tx, ORG, crypto).storefront({ propertyId }),
        )
      )[0]!;
    const before = await card();
    expect(before.kind).toBe("single_unit");
    expect(before.sleeps).toBeGreaterThan(0);
    expect(before.listedOn).toEqual([]);
    const airbnb = Id.next();
    await run(async (tx) => {
      const channels = new DrizzleChannelRepository(tx, ORG);
      await channels.insertConnection({
        id: airbnb,
        propertyId,
        adapterCode: "AirBNB",
        settings: {},
      });
      await channels.updateConnection(airbnb, { state: "active", isActive: true });
      // set here, 15 %; Airbnb confirmed 10 % and that is what its guests pay
      await tx.execute(
        sql`update property set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{pricing}', '{"markupBps":{"airbnb":1500}}'::jsonb) where id = ${propertyId}`,
      );
      await new DrizzleChannelMarkupRepository(tx, ORG).took(
        airbnb,
        1000,
        "test",
        "2026-05-01T00:00:00Z",
      );
      for (const [i, rating, hidden] of [
        [1, 10, false],
        [2, 8, false],
        [3, 2, true],
      ] as const)
        await tx.insert(schema.review).values({
          id: Id.next(),
          orgId: ORG,
          propertyId,
          providerReviewId: `rv-${String(i)}`,
          ota: "AirBNB",
          rating,
          body: "ok",
          insertedAt: "2026-05-01T00:00:00Z",
          hidden,
        });
    });
    const after = await card();
    expect(after.listedOn).toEqual(["airbnb"]);
    expect(after.markupBps).toEqual({ airbnb: 1000 });
    // the hidden review (Airbnb holds it back until the host reviews) does not count
    expect(after.reviews).toEqual({ count: 2, ratingSum: 18 });
  });

  it("shows several places each with what is its own, read together as if read alone", async () => {
    const [faro, sintra] = await Promise.all(
      ["Faro Loft", "Sintra House"].map(async (title) => {
        const made = await run((tx) =>
          createProperty(
            {
              repo: new DrizzlePropertyRepository(tx, ORG),
              clock,
              orgId: ORG,
              horizonDays: 60,
              webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
            },
            { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
          ),
        );
        if (!made.ok) throw made.error;
        return { id: made.value.property.id, planId: made.value.ratePlans[0]!.id };
      }),
    );
    await run(async (tx) => {
      await tx.update(schema.property).set({ state: "live" });
      for (const { id } of [faro!, sintra!]) await enableDirectChannel(deps, tx, ORG, id, true);
      await new DrizzleBookingEngineRepository(tx, ORG, crypto).saveSettings(faro!.id, {
        attributes: ["pool"],
      });
      // more photos than a page shows, saved in any order
      for (const position of [40, ...Array.from({ length: 40 }, (_, i) => 39 - i)])
        await tx.insert(schema.photo).values({
          id: Id.next(),
          orgId: ORG,
          propertyId: faro!.id,
          storageKey: `faro-${String(position)}`,
          position,
        });
      for (const title of ["Flexible", "Strict"])
        await tx
          .insert(schema.policy)
          .values({ id: Id.next(), orgId: ORG, propertyId: sintra!.id, title });
      await tx.execute(
        sql`update rate_day set values = values || '{"rate": 7700}'::jsonb where rate_plan_id = ${sintra!.planId}`,
      );
    });

    const stay = { arrivalDate: "2026-06-24", departureDate: "2026-06-27", adults: 2, children: 0 };
    const cards = await run((tx) => searchPortfolio(deps, tx, ORG, stay));
    expect(cards.map((c) => c.property.title)).toEqual(["Douro Flat", "Faro Loft", "Sintra House"]);
    for (const card of cards) {
      const { id } = card.property;
      const [alone] = await run((tx) =>
        new DrizzleBookingEngineRepository(tx, ORG, crypto).storefront({ propertyId: id }),
      );
      expect(card.property).toEqual(alone);
      const { offers } = await run((tx) => searchProperty(deps, tx, ORG, id, stay));
      expect(offers).toContainEqual(card.from);
    }
    const [, loft, house] = cards;
    expect(loft!.property.photos.map((p) => p.storageKey)).toEqual(
      Array.from({ length: 40 }, (_, i) => `faro-${String(i)}`),
    );
    expect(loft!.property.policy).toBe(null);
    expect(house!.property.photos).toEqual([]);
    expect(house!.property.policy?.title).toBe("Flexible");
    expect(house!.from?.roomMinor).toBe(3 * 7_700);
    // a filter leaves the others out, whatever was read for them
    const withPool = await run((tx) =>
      searchPortfolio(deps, tx, ORG, stay, { attributes: ["pool"] }),
    );
    expect(withPool.map((c) => c.property.title)).toEqual(["Faro Loft"]);

    // three places take as many questions to the database as one of them
    const asked = (filter: { attributes?: string[] }) =>
      run(async (tx) => {
        let questions = 0;
        const counted = new Proxy(tx, {
          get(target, key) {
            if (key === "execute" || key === "select") questions += 1;
            const value: unknown = Reflect.get(target, key);
            return typeof value === "function" ? (value.bind(target) as unknown) : value;
          },
        });
        await searchPortfolio(deps, counted, ORG, stay, filter);
        return questions;
      });
    expect(await asked({})).toBe(await asked({ attributes: ["pool"] }));

    // nothing free anywhere: each offers the other dates it would offer alone
    await run((tx) =>
      tx.execute(
        sql`update availability_day set available = 0 where org_id = ${ORG} and date = '2026-06-25'`,
      ),
    );
    const others = await run((tx) => searchPortfolio(deps, tx, ORG, stay));
    expect(others.map((c) => c.property.title)).toEqual(cards.map((c) => c.property.title));
    for (const { property, instead, quote } of others) {
      const alone = await run((tx) => searchProperty(deps, tx, ORG, property.id, stay));
      expect(alone.others).toContainEqual(expect.objectContaining({ ...instead, quote }));
    }
  });
});

/**
 * A hosted checkout (Whop, ADR-0014): the confirm sends the guest to the provider's page, the
 * return confirms again, and a guest who paid but never came back still gets the booking when
 * the hold expires (never silently lose a booking); one still paying keeps the room for a while.
 */
describe("hosted checkout (spec 10 §10.4, ADR-0014)", () => {
  const redirect = new HostedPayments();
  const hosted = (): EngineDeps => ({ ...deps, payments: redirect });
  const holdState = async (id: string) =>
    (
      await run((tx) =>
        rawRows<{ state: string; booking_id: string | null; intent: string | null }>(
          tx,
          sql`select h.state, h.booking_id, a.intent_ref as intent
              from booking_hold h left join payment_attempt a on a.hold_id = h.id where h.id = ${id}`,
        ),
      )
    )[0]!;

  it("needs no card: the guest is sent to the provider's page and comes back to this checkout", async () => {
    const hold = await run((tx) =>
      createHold(hosted(), tx, ORG, holdInput("2026-06-01", "2026-06-03")),
    );
    await run((tx) => saveHoldGuest(hosted(), tx, ORG, hold.holdId, guest, false));
    const r = await confirmBooking(
      hosted(),
      ORG,
      { holdId: hold.holdId, paymentMethodToken: null },
      run,
    );
    expect(r).toEqual({
      state: "requires_action",
      holdId: hold.holdId,
      nextAction: `https://pay.example/${redirect.last}`,
    });
    const sent = redirect.created.at(-1)!;
    expect(sent.paymentMethodToken).toBe("");
    expect(sent.returnUrl).toBe(
      `https://pms.example/book/${propertyId}/checkout/${hold.holdId}?paid=1`,
    );
    expect((await holdState(hold.holdId)).intent).toBe(redirect.last);
    // back from the page, paid: the same hold confirms
    redirect.pay(redirect.last);
    const back = await confirmBooking(
      hosted(),
      ORG,
      { holdId: hold.holdId, paymentMethodToken: null, back: true },
      run,
    );
    expect(back.state).toBe("confirmed");
  });

  it("books the stay of a guest who paid and never came back, keeps the room of one still paying, then gives it back", async () => {
    const start = clock.now().toString();
    const paid = await run((tx) =>
      createHold(hosted(), tx, ORG, holdInput("2026-06-10", "2026-06-12")),
    );
    const paying = await run((tx) =>
      createHold(hosted(), tx, ORG, holdInput("2026-06-20", "2026-06-22")),
    );
    for (const h of [paid, paying]) {
      await run((tx) => saveHoldGuest(hosted(), tx, ORG, h.holdId, guest, false));
      await confirmBooking(hosted(), ORG, { holdId: h.holdId, paymentMethodToken: null }, run);
    }
    const paidIntent = (await holdState(paid.holdId)).intent!;
    redirect.pay(paidIntent);
    try {
      clock.advance({ minutes: 20 });
      // on the provider's page the room is really kept: no channel can sell it either
      expect(await expireHolds(hosted())).toBe(0);
      expect(await sweepPayments(hosted())).toEqual({ paid: 1, failed: 0, dropped: 0 });
      const converted = await holdState(paid.holdId);
      expect(converted.state).toBe("converted");
      expect(converted.booking_id).toBeTruthy();
      const [pay] = await run((tx) =>
        rawRows<{ provider_ref: string }>(
          tx,
          sql`select provider_ref from payment where folio_id in (select id from folio where booking_id = ${converted.booking_id})`,
        ),
      );
      expect(pay?.provider_ref).toBe(`pay_${paidIntent}`);
      expect((await holdState(paying.holdId)).state).toBe("held");
      expect(await availability("2026-06-20")).toBe(0);
      clock.advance({ minutes: 40 });
      await expireHolds(hosted());
      expect((await holdState(paying.holdId)).state).toBe("expired");
      expect(await availability("2026-06-20")).toBe(1);
    } finally {
      clock.set(start);
    }
  });
});

describe("who the guests are, at rest (spec 13 PRIV-1)", () => {
  it("is readable nowhere but where a room says who sleeps in it", async () => {
    const names = ["Silva", "ana@example.com", "cot for the baby"];
    expect(await columnsWith(handle.db, names)).toEqual(["booking_room.guest_names"]);
  });
});
