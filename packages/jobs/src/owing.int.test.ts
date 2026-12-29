import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  FakeClock,
  FakePaymentProvider,
  Id,
  LocalDate,
  UnconfiguredPaymentProvider,
  type Crypto,
  type PaymentProvider,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleReservationRepository,
  orgsWithOpenAmounts,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
} from "@pms/db";
import { amountToAskFor, whomNotToAsk } from "./ask-to-pay.js";
import { guestPaymentStats } from "./financial-overview.js";
import { guestsOwing, outlook, stepNow, turnOf, type GuestOwing } from "./owing.js";
import { letterFor } from "./payments.js";

/**
 * Whose turn it is (spec 10 §10.4d, 11 §11.5b): what the job does with an amount, what the pages say
 * about it, and who should have paid by now. The bookings are written as rows, one for each way a
 * guest can owe something.
 */
let handle: DbHandle;
const ORG = Id.next();
const LISBON = Id.next();
const YORK = Id.next();
/** Nothing goes out from here by itself. */
const SLEEPY = Id.next();
const TODAY = "2026-07-10";
const clock = new FakeClock(`${TODAY}T10:00:00Z`);
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const cards = new FakePaymentProvider();
const run = <T>(fn: Parameters<typeof asSystem<T>>[2]) => asSystem(handle.db, ORG, fn);
const day = (n: number): string => LocalDate.parse(TODAY).plusDays(n).toString();
const at = (n: number): string => `${day(n)}T10:30:00Z`;

interface Amount {
  /** Days from today, negative for a day that has gone by. */
  due: number;
  minor: number;
  byHand?: boolean;
  /** Days from today on which the card was last refused, and how often it was. */
  refused?: [on: number, times: number, reason?: string];
  /** Days from today on which the guest was last asked, and how often. */
  asked?: [on: number, times: number];
  /** The message that asked them last never got through. */
  lost?: true;
}
interface Stay {
  name: string;
  /** Days from today. */
  from: number;
  nights?: number;
  /** €400 when nothing is said. */
  costs?: number;
  place?: string;
  /** Sold by this channel; otherwise here. */
  channel?: string;
  collects?: "ota" | "property" | null;
  cancelledOn?: number;
  /** The channel sent a card of its own for the price. */
  virtualCard?: true;
  /** A channel's booking carries no terms. */
  terms?: boolean;
  /** They were told that they would be written to. */
  agreed?: boolean;
  email?: boolean;
  card?: boolean;
  amounts?: Amount[];
  /** Paid by any means. */
  paid?: number;
  /** Charged on top of the nights: the tax, or what a cancelled stay cost. */
  fee?: number;
}

async function stay(o: Stay): Promise<string> {
  const id = Id.next();
  const guest = Id.next();
  const folio = Id.next();
  const place = o.place ?? LISBON;
  await run(async (tx) => {
    await tx.insert(schema.guest).values({
      id: guest,
      orgId: ORG,
      propertyId: place,
      nameEnc: `s:${o.name}`,
      surnameEnc: "s:Silva",
      emailEnc: o.email === false ? null : `s:${o.name.toLowerCase()}@example.com`,
      dedupeHash: o.name,
    });
    const made = `${day(Math.min(o.from, 0) - 60)}T09:00:00Z`;
    await tx.execute(
      sql`insert into booking (id, org_id, property_id, guest_id, channex_booking_id, ota_name, ota_reservation_code, status, payment_collect,
            arrival_date, departure_date, currency, total_amount_minor, created_at, updated_at, last_revision_inserted_at)
          values (${id}, ${ORG}, ${place}, ${guest}, ${id}, ${o.channel ?? "direct"}, ${o.name.toUpperCase()}, ${o.cancelledOn === undefined ? "new" : "cancelled"},
            ${o.collects === undefined ? "property" : o.collects}, ${day(o.from)}, ${day(o.from + (o.nights ?? 2))}, 'EUR', ${o.costs ?? 40_000}, ${made},
            ${o.cancelledOn === undefined ? made : at(o.cancelledOn)}, ${o.cancelledOn === undefined ? made.slice(0, 19) : at(o.cancelledOn).slice(0, 19)})`,
    );
    if (o.terms ?? !o.channel)
      await tx.execute(
        sql`insert into booking_terms (booking_id, org_id, taxes, ask_guest)
            values (${id}, ${ORG}, '{"vatBps":0,"cityTaxPerPersonNightMinor":0,"cityTaxMaxNights":0}', ${o.agreed ?? true})`,
      );
    if (o.card || o.virtualCard)
      await tx.insert(schema.paymentInstrument).values({
        id: Id.next(),
        orgId: ORG,
        bookingId: id,
        type: o.virtualCard ? "virtual_card" : "saved_card",
        providerTokenRef: o.virtualCard ? null : "s:kept",
        cardType: "visa",
        maskedNumber: "**** 4242",
      });
    if (o.paid !== undefined || o.fee !== undefined) {
      await tx.execute(
        sql`insert into folio (id, org_id, property_id, booking_id, label, currency) values (${folio}, ${ORG}, ${place}, ${id}, 'Main', 'EUR')`,
      );
      if (o.paid)
        await tx.execute(
          sql`insert into payment (id, org_id, folio_id, method, amount_minor, state) values (${Id.next()}, ${ORG}, ${folio}, 'cash', ${o.paid}, 'captured')`,
        );
      if (o.fee)
        await tx.execute(
          sql`insert into folio_line (id, org_id, folio_id, kind, description, date, amount_minor) values (${Id.next()}, ${ORG}, ${folio}, 'extra', 'Fee', ${day(o.cancelledOn ?? 0)}, ${o.fee})`,
        );
    }
    const lost = async (): Promise<string> => {
      const threadId = Id.next();
      const messageId = Id.next();
      await tx.insert(schema.messageThread).values({
        ...{ id: threadId, orgId: ORG, propertyId: place, bookingId: id, provider: "booking_com" },
        ...{ providerThreadId: `booking:${id}`, kind: "booking", state: "open" },
      });
      await tx.insert(schema.message).values({
        ...{ id: messageId, orgId: ORG, threadId, kind: "guest_message", direction: "outbound" },
        ...{ authorType: "automation", bodyEnc: "s:Pay", deliveryState: "failed", sentAt: at(-1) },
      });
      return messageId;
    };
    for (const a of o.amounts ?? [])
      await tx.insert(schema.paymentSchedule).values({
        askedIn: a.lost ? await lost() : null,
        id: Id.next(),
        orgId: ORG,
        bookingId: id,
        kind: a.byHand ? "request" : "rule",
        // one open amount for each part of a plan
        ruleId: a.byHand ? null : Id.next(),
        name: "Balance",
        dueOn: day(a.due),
        amountMinor: a.minor,
        currency: "EUR",
        ...(a.refused
          ? {
              triedAt: at(a.refused[0]),
              attempts: a.refused[1],
              lastError: a.refused[2] ?? "insufficient_funds",
            }
          : {}),
        ...(a.asked ? { askedAt: at(a.asked[0]), asks: a.asked[1] } : {}),
      });
  });
  return id;
}

const list = async (
  o: { limit?: number; pressing?: boolean; payments?: PaymentProvider } = {},
): Promise<{ rows: GuestOwing[]; total: number }> =>
  run((tx) =>
    guestsOwing({ clock, crypto, payments: o.payments ?? cards }, tx, ORG, { limit: 100, ...o }),
  );
/** What a page says about each guest: how much, whose turn, when or why, and whether it presses. */
const says = async (payments: PaymentProvider = cards) =>
  Object.fromEntries(
    (await list({ payments })).rows.map((r) => [
      r.guest!.split(" ")[0]!,
      [r.amountMinor / 100, r.turn, r.why ?? r.on, r.pressing].join(" "),
    ]),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-owing", country: "PT", defaultCurrency: "EUR" }),
  );
  await run((tx) =>
    tx.execute(
      sql`insert into property (id, org_id, title, kind, currency, timezone, state) values
          (${LISBON}, ${ORG}, 'Alfama Loft', 'single_unit', 'EUR', 'Europe/Lisbon', 'live'),
          (${YORK}, ${ORG}, 'Brooklyn Walk-up', 'single_unit', 'EUR', 'America/New_York', 'live'),
          (${SLEEPY}, ${ORG}, 'Quiet Corner', 'single_unit', 'EUR', 'Europe/Lisbon', 'live')`,
    ),
  );
  await run((tx) =>
    tx.execute(
      sql`update property set settings = '{"automation_kill_switch": true}' where id = ${SLEEPY}`,
    ),
  );
});
afterAll(() => handle.close());
beforeEach(async () => {
  clock.set(`${TODAY}T10:00:00Z`);
  await run(async (tx) => {
    for (const table of ["payment_attempt", "payment_schedule", "payment_instrument"])
      await tx.execute(sql`delete from ${sql.identifier(table)} where org_id = ${ORG}`);
    // the guests of the test before owe nothing, and never did
    await tx.execute(
      sql`update booking set payment_collect = 'ota' where org_id = ${ORG} and payment_collect is distinct from 'ota'`,
    );
    await tx.execute(sql`delete from folio_line where org_id = ${ORG}`);
    await tx.execute(sql`delete from payment where org_id = ${ORG}`);
  });
});

describe("guests who should have paid by now", () => {
  it("says of each whose turn it is, what happens next, and why it is ours", async () => {
    const rest = 20_000;
    const soon = { from: 14, paid: 20_000 };
    await stay({ ...soon, name: "Card", card: true, amounts: [{ due: 0, minor: rest }] });
    await stay({ ...soon, name: "Mail", amounts: [{ due: 0, minor: rest }] });
    await stay({
      ...soon,
      name: "Again",
      card: true,
      amounts: [{ due: -1, minor: rest, refused: [-1, 1], asked: [-1, 1] }],
    });
    await stay({
      ...soon,
      name: "Thrice",
      amounts: [{ due: -8, minor: rest, asked: [-1, 3] }],
    });
    await stay({ ...soon, name: "Quiet", agreed: false, amounts: [{ due: 0, minor: rest }] });
    await stay({ ...soon, name: "Silent", agreed: false, amounts: [{ due: -1, minor: rest }] });
    await stay({ ...soon, name: "Nowhere", email: false, amounts: [{ due: -2, minor: rest }] });
    await stay({
      ...soon,
      name: "Channel",
      channel: "BookingCom",
      amounts: [{ due: -2, minor: rest }],
    });
    await stay({ ...soon, name: "Old", amounts: [{ due: -46, minor: rest }] });
    // nothing is due yet, or nobody owes anything
    await stay({ ...soon, name: "Later", amounts: [{ due: 3, minor: rest }] });
    await stay({ ...soon, name: "Even", paid: 40_000 });

    expect(await says()).toEqual({
      Card: `200 charge ${TODAY} false`,
      Mail: `200 ask ${TODAY} false`,
      // tried again a day later, before the next letter
      Again: `200 charge ${TODAY} false`,
      Thrice: "200 yours asked true",
      Quiet: "200 yours not_asked false",
      Silent: "200 yours not_asked true",
      Nowhere: "200 yours no_address true",
      Channel: "200 yours not_asked true",
      Old: "200 yours long_ago true",
    });
    // where no card can be charged and nothing says how else to pay, nobody can be asked
    expect(await says(new UnconfiguredPaymentProvider())).toMatchObject({
      Card: "200 yours no_way false",
      Mail: "200 yours no_way false",
      Channel: "200 yours no_way true",
    });
  });

  it("asks a channel's guest who pays the host like everybody else, and says why where it does not", async () => {
    const due = (a: Partial<Amount> = {}) => ({
      ...{ from: 14, paid: 20_000, terms: true, email: false },
      amounts: [{ due: 0, minor: 20_000, ...a }],
    });
    // in the channel's conversation nobody needs an address; where there is none they do
    await stay({ ...due(), name: "Booking", channel: "BookingCom" });
    await stay({ ...due(), name: "Vrbo", channel: "Vrbo", email: true });
    await stay({ ...due(), name: "Agoda", channel: "Agoda" });
    // the channel's own card pays the price, and not what somebody here asks for besides
    await stay({ ...due(), name: "Card", channel: "Expedia", virtualCard: true });
    await stay({ ...due({ byHand: true }), name: "Late", channel: "Expedia", virtualCard: true });
    // nobody says who takes the price, until somebody here does
    const unclear = { channel: "BookingCom", collects: null };
    await stay({ ...due(), ...unclear, name: "Unclear", agreed: false });
    await stay({ ...due(), ...unclear, name: "Said" });
    await stay({ ...due({ byHand: true }), ...unclear, name: "Extra", terms: false });
    await stay({ ...due(), name: "Sleepy", place: SLEEPY, email: true });
    await stay({ ...due({ asked: [-1, 1], lost: true }), name: "Lost", channel: "BookingCom" });
    expect(await says()).toEqual({
      Booking: `200 ask ${TODAY} false`,
      Vrbo: `200 ask ${TODAY} false`,
      Agoda: "200 yours no_address false",
      Card: "200 yours virtual_card false",
      Late: `200 ask ${TODAY} false`,
      Unclear: "200 yours unclear false",
      Said: `200 ask ${TODAY} false`,
      Extra: `200 ask ${TODAY} false`,
      Sleepy: "200 yours stopped false",
      Lost: "200 yours undelivered false",
    });
  });

  it("knows what is paid at the door, who left without paying, and what a cancelled stay cost", async () => {
    await stay({ name: "Door", from: 0 });
    await stay({ name: "Staying", from: -1, nights: 5, paid: 10_000 });
    await stay({ name: "Left", from: -4 });
    await stay({ name: "Tonight", from: 1 });
    await stay({ name: "Fee", from: 20, cancelledOn: -3, paid: 0, fee: 5_000 });
    // a channel's guest of a host who writes no payments down
    await stay({ name: "Booking", from: -4, channel: "BookingCom" });
    await stay({ name: "Airbnb", from: -4, channel: "Airbnb", collects: "ota" });
    expect(await says()).toEqual({
      Door: "400 yours door false",
      Staying: "300 yours door false",
      Left: "400 yours left true",
      Fee: "50 yours cancelled true",
      Booking: "400 yours left false",
    });
    const { rows, total } = await list({ limit: 4 });
    // the longest owed first, and last of all what nobody keeps books of
    expect(rows.map((r) => [r.reference, r.since])).toEqual([
      ["LEFT", day(-4)],
      ["FEE", day(-3)],
      ["STAYING", day(-1)],
      ["DOOR", TODAY],
    ]);
    expect(total).toBe(5);
    const today = await list({ pressing: true });
    expect(today.rows.map((r) => r.reference)).toEqual(["LEFT", "FEE"]);
  });

  it("is the same list as Balance due, and the same sum as the tile", async () => {
    await stay({ name: "One", from: -4, paid: 10_000 });
    await stay({ name: "Two", from: 14, amounts: [{ due: -2, minor: 15_000 }] });
    // more was asked for than is still owed
    await stay({ name: "Three", from: 14, paid: 39_000, amounts: [{ due: -2, minor: 15_000 }] });
    // asked for by a day to come, by hand: not owed before it, though the stay has begun
    await stay({
      name: "Four",
      from: -1,
      nights: 6,
      amounts: [{ due: 2, minor: 40_000, byHand: true }],
    });
    const owing = await run((tx) =>
      guestsOwing({ clock, crypto, payments: cards }, tx, ORG, { limit: 100 }),
    );
    expect(owing.rows.map((r) => [r.reference, r.amountMinor])).toEqual([
      ["ONE", 30_000],
      ["TWO", 15_000],
      ["THREE", 1_000],
    ]);
    expect(owing.amounts).toEqual([{ currency: "EUR", minor: 46_000 }]);
    const view = await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).list({ view: "balance_due" }, TODAY),
    );
    expect(view.rows.map((r) => r.id).sort()).toEqual(owing.rows.map((r) => r.bookingId).sort());
    const stats = await run((tx) => guestPaymentStats({ clock }, tx, ORG));
    expect([stats.late, stats.lateCount]).toEqual([owing.amounts, 3]);
  });

  it("waits while somebody is paying, and never charges a card for what was asked by hand", async () => {
    const paying = await stay({
      name: "Paying",
      from: 14,
      paid: 20_000,
      amounts: [{ due: -9, minor: 20_000, asked: [-2, 3] }],
    });
    await stay({
      name: "Asked",
      from: 14,
      card: true,
      paid: 30_000,
      amounts: [{ due: 0, minor: 10_000, byHand: true }],
    });
    await run((tx) =>
      tx.execute(
        sql`insert into payment_attempt (id, org_id, booking_id, schedule_id, provider, source, amount_minor, currency, state, created_at)
            select ${Id.next()}, org_id, booking_id, id, 'fake', 'guest', amount_minor, currency, 'open', ${`${TODAY}T09:50:00Z`} from payment_schedule where booking_id = ${paying}`,
      ),
    );
    expect(await says()).toEqual({
      Paying: "200 wait  false",
      Asked: `100 ask ${TODAY} false`,
    });
  });

  it("does not press for who left long ago", async () => {
    await stay({ name: "Spring", from: -60 });
    await stay({ name: "June", from: -20 });
    expect((await list()).rows.map((r) => r.reference)).toEqual(["SPRING", "JUNE"]);
    expect((await list({ pressing: true })).rows.map((r) => r.reference)).toEqual(["JUNE"]);
  });
});

describe("asking a guest to pay, without naming an amount (PAY-13)", () => {
  const ask = (bookingId: string, payments: PaymentProvider = cards) =>
    run((tx) => amountToAskFor({ clock, payments }, tx, ORG, { bookingId, by: null }));
  /** What they are asked for, by when and in which letter; or why they are not. */
  const asked = async (bookingId: string) => {
    const a = await ask(bookingId);
    return typeof a === "string" ? a : [a.amountMinor / 100, a.dueOn, letterFor(a)].join(" ");
  };
  /** What the guest can still be asked for: a planned payment, or an amount named by hand. */
  const open = async (bookingId: string) =>
    (
      await run((tx) => outlook({ clock, payments: cards }, tx, ORG, { bookingIds: [bookingId] }))
    ).map((a) => [a.kind, a.amountMinor / 100, a.note, a.asks]);
  const soon = { from: 14, paid: 10_000 };

  it("takes the payment that is due, else the next one, else all that is open", async () => {
    const due = await stay({ ...soon, name: "Due", amounts: [{ due: -2, minor: 30_000 }] });
    expect(await asked(due)).toBe(`300 ${day(-2)} payment_due`);
    const again = await stay({
      ...soon,
      name: "Again",
      amounts: [
        { due: -6, minor: 10_000, asked: [-3, 2] },
        { due: 7, minor: 20_000 },
      ],
    });
    expect(await asked(again)).toBe(`100 ${day(-6)} payment_reminder`);
    const refused = await stay({
      ...soon,
      name: "Refused",
      card: true,
      amounts: [{ due: -2, minor: 30_000, refused: [-1, 1], asked: [-2, 1] }],
    });
    expect(await asked(refused)).toBe(`300 ${day(-2)} payment_declined`);
    const ahead = await stay({
      ...soon,
      name: "Ahead",
      amounts: [
        { due: 7, minor: 10_000 },
        { due: 9, minor: 20_000 },
      ],
    });
    expect(await asked(ahead)).toBe(`100 ${day(7)} payment_due`);
    for (const id of [due, again, refused]) expect((await open(id))[0]![0]).toBe("rule");

    // nothing is planned: what is open is asked for today, as an amount of its own
    const door = await stay({ ...soon, name: "Door" });
    expect(await asked(door)).toBe(`300 ${TODAY} payment_due`);
    expect(await open(door)).toEqual([["request", 300, null, 0]]);
    // the same again is the same amount
    expect(await asked(door)).toBe(`300 ${TODAY} payment_due`);
    expect(await open(door)).toHaveLength(1);
  });

  it("makes one of all that is due, and goes on counting", async () => {
    const id = await stay({
      ...{ name: "Several", from: 0, paid: 10_000 },
      amounts: [
        { due: -9, minor: 12_000, asked: [-2, 3] },
        { due: -1, minor: 5_000 },
        { due: -1, minor: 3_000, byHand: true },
        { due: 2, minor: 4_000, byHand: true },
      ],
    });
    // €300 is open, and €40 of it was asked for by a later day
    expect((await list()).rows.map((r) => r.amountMinor)).toEqual([26_000]);
    expect(await asked(id)).toBe(`260 ${TODAY} payment_reminder`);
    expect(await open(id)).toEqual([
      ["request", 260, null, 3],
      ["request", 40, null, 0],
    ]);
    expect((await list()).rows.map((r) => [r.amountMinor, r.asks])).toEqual([[26_000, 3]]);
  });

  it("says why somebody is not asked, and leaves what is open alone", async () => {
    const due: Pick<Stay, "from" | "paid" | "amounts"> = {
      ...soon,
      amounts: [
        { due: -2, minor: 10_000 },
        { due: -1, minor: 20_000 },
      ],
    };
    const never = {
      airbnb: await stay({ ...due, name: "Airbnb", channel: "AirBNB" }),
      virtual_card: await stay({ ...due, name: "Card", channel: "Expedia", virtualCard: true }),
      no_address: await stay({ ...due, name: "Nowhere", email: false }),
    };
    for (const [why, id] of Object.entries(never)) {
      expect(await asked(id)).toBe(why);
      expect(await open(id)).toHaveLength(2);
    }
    const fine = await stay({ ...due, name: "Fine" });
    expect(await ask(fine, new UnconfiguredPaymentProvider())).toBe("no_way");
    expect(
      await run((tx) =>
        whomNotToAsk({ payments: cards }, tx, ORG, [...Object.values(never), fine]),
      ),
    ).toEqual(new Map(Object.entries(never).map(([why, id]) => [id, why])));

    expect(await asked(await stay({ name: "Over", from: 14, cancelledOn: -3, fee: 12_000 }))).toBe(
      "cancelled",
    );
    expect(await asked(await stay({ name: "Even", from: 14, paid: 40_000 }))).toBe("nothing_open");
    const today = await stay({
      ...soon,
      name: "Today",
      amounts: [{ due: -5, minor: 30_000, asked: [0, 2] }],
    });
    expect(await asked(today)).toBe("asked_today");
    const paying = await stay({ ...due, name: "Paying" });
    await run((tx) =>
      tx.execute(
        sql`insert into payment_attempt (id, org_id, booking_id, schedule_id, provider, source, amount_minor, currency, state, created_at)
            select ${Id.next()}, org_id, booking_id, id, 'fake', 'guest', amount_minor, currency, 'open', ${`${TODAY}T09:50:00Z`} from payment_schedule where booking_id = ${paying} and amount_minor = 10000`,
      ),
    );
    expect(await asked(paying)).toBe("paying");
  });

  it("asks a guest whose channel paid the price for what was charged here on top", async () => {
    const id = await stay({
      ...{ name: "Taxed", from: 0, channel: "BookingCom", virtualCard: true },
      ...{ paid: 40_000, fee: 1_400 },
    });
    expect(await asked(id)).toBe(`14 ${TODAY} payment_due`);
  });

  it("says of an amount to come what happens on its day", async () => {
    const turns = async (o: Partial<Stay>) => {
      const id = await stay({ ...soon, name: "Later", amounts: [{ due: 5, minor: 30_000 }], ...o });
      const [a] = await run((tx) =>
        outlook({ clock, payments: cards }, tx, ORG, { bookingIds: [id] }),
      );
      return turnOf(a!);
    };
    expect(await turns({})).toEqual({ turn: "ask", on: day(5), why: null });
    expect(await turns({ card: true })).toEqual({ turn: "charge", on: day(5), why: null });
    expect(await turns({ agreed: false })).toEqual({ turn: "yours", on: null, why: "not_asked" });
  });
});

describe("what is done, and when", () => {
  it("goes by the clock where the place is", async () => {
    const here = await stay({ name: "Here", from: 14, amounts: [{ due: 0, minor: 20_000 }] });
    const there = await stay({
      name: "There",
      from: 14,
      place: YORK,
      amounts: [{ due: 0, minor: 20_000 }],
    });
    const steps = async (iso: string) => {
      clock.set(iso);
      const all = await run((tx) =>
        outlook({ clock, payments: cards }, tx, ORG, { ago: 45, ahead: 3 }),
      );
      const of = (id: string) => {
        const a = all.find((x) => x.bookingId === id)!;
        return [a.today, a.hour, stepNow({ clock }, a)].join(" ");
      };
      return [of(here), of(there)];
    };
    // eleven in Lisbon and six in New York
    expect(await steps("2026-07-10T10:00:00Z")).toEqual(["2026-07-10 11 ask", "2026-07-10 6 "]);
    expect(await steps("2026-07-10T14:00:00Z")).toEqual(["2026-07-10 15 ask", "2026-07-10 10 ask"]);
    // the evening before, New York is a day behind
    expect(await steps("2026-07-10T02:00:00Z")).toEqual(["2026-07-10 3 ", "2026-07-09 22 "]);
  });

  it("looks only where something may be due soon, or was not long ago", async () => {
    const orgs = (iso: string) =>
      withoutTenant(handle.db, (tx) => orgsWithOpenAmounts(tx, iso, { ago: 45, ahead: 3 }));
    await stay({ name: "Four", from: 30, amounts: [{ due: 4, minor: 20_000 }] });
    expect(await orgs(`${TODAY}T10:00:00Z`)).toEqual([]);
    expect(await orgs(`${day(1)}T10:00:00Z`)).toEqual([ORG]);
    expect(await orgs(`${day(49)}T10:00:00Z`)).toEqual([ORG]);
    expect(await orgs(`${day(50)}T10:00:00Z`)).toEqual([]);
  });
});
