import {
  chargeLines,
  DEFAULT_PRICING,
  DEPOSIT_DAYS,
  firstAfter,
  Id,
  LocalDate,
  localTime,
  localToInstant,
  nextSteps,
  parsePolicy,
  planDeposit,
  planPayments,
  READY_PLANS,
  rulesOf,
  stayCharges,
  type BookedExtra,
  type Extra,
  type InstalmentTerms,
  type PaymentPlan,
  type StayFee,
  type TaxRules,
} from "@pms/core";
import {
  chunks,
  DrizzleBookingEngineRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePricingDefaultsRepository,
  schema,
  type Tx,
} from "@pms/db";
import type { WebContainer } from "../container";
import { CHARGES, EXTRAS, HOW_TO_PAY } from "./data";
import type { SeededStay } from "./history";
import type { PlacedProperty } from "./stays";

/**
 * What guests paid the host, when and how (spec 12 §12.3b): every stay follows the plan of its
 * place as if the jobs had been running all along. Worked out with the rules of the product, so that
 * what comes next follows from what is here, and written in a few statements for a year of stays.
 */

const ZONE = "Europe/Lisbon";
const CURRENCY = "EUR";
const HOUR = 3_600_000;

/** The first round of the jobs on a day, and the one in which deposits go back. */
const MORNING = "09:03";
const EVENING = "18:02";
const COMES = "17:20";
const LEAVES = "10:50";
/** Nobody is written to before nine or after eight. */
const NIGHT = { from: "20:00", to: "09:00" };
/** A transfer is there the day after somebody was asked for it. */
const TRANSFER = 26 * HOUR;

const DEPOSIT_MINOR = 20_000;
/** What went back for an evening without hot water, and what a lamp cost. */
const SORRY = { minor: 4_000, why: "No hot water on the first evening" };
const LAMP = { minor: 4_500, why: "Bedside lamp broken" };
const REFUSAL = "insufficient_funds";
/** What a card processor that only pretends reads from a card (`FakePaymentProvider`). */
const CARD = { good: "card:sample", refused: "card:sample:decline" };
/** Everything the sample was ever paid stands on a reference that no card processor knows. */
const ref = (id: string): string => `sample:${id}`;

/** So many of Booking.com's guests in the house still owe their stay, as on any real morning. */
const STILL_OWE = 2;
/** One in so many pays by transfer, one in so many at the place in cash, one in so many has an extra. */
const ONE_IN = { transfer: 5, cash: 5, extra: 3 };

// ---- what is agreed ---------------------------------------------------------------------------------

/** What a stay at one place costs beyond its nights, and how whoever books with the host pays. */
export interface HouseTerms {
  fees: StayFee[];
  taxes: TaxRules;
  extras: Array<Extra & { description: string }>;
  plan: PaymentPlan;
}

const planOf = (
  p: Pick<PaymentPlan, "name" | "channels" | "propertyIds" | "keepCard" | "deposit" | "position">,
  parts: readonly InstalmentTerms[],
): PaymentPlan => ({
  ...{ ...p, id: Id.next(), enabled: true, currency: p.deposit ? CURRENCY : null },
  parts: parts.map((part) => ({ ...part, id: Id.next() })),
});

/**
 * The host's own prices and plans: a last clean, the town's tax, extras; whoever books a home with the
 * host pays in two parts, in the guest house at the desk, and the guests of Booking.com a week before
 * they come. That last plan is new: only who booked since is held to it.
 */
export function termsOf(places: readonly PlacedProperty[]): {
  plans: PaymentPlan[];
  houses: Map<string, HouseTerms>;
} {
  const guestHouses = places.filter((p) => p.listing.kind === "multi_unit").map((p) => p.id);
  const direct = { channels: ["direct"], keepCard: true };
  const homes = planOf(
    {
      ...{ ...direct, name: "Booked with us", propertyIds: [], position: 0 },
      deposit: { amountMinor: DEPOSIT_MINOR, ...DEPOSIT_DAYS },
    },
    READY_PLANS.part_now,
  );
  const atTheDesk = planOf(
    {
      ...direct,
      name: "Casa do Largo, at the desk",
      propertyIds: guestHouses,
      deposit: null,
      position: 1,
    },
    READY_PLANS.on_arrival,
  );
  const bookingCom = planOf(
    {
      ...{ name: "Booking.com, a week before", channels: ["booking_com"], propertyIds: [] },
      ...{ keepCard: false, deposit: null, position: 2 },
    },
    [{ trigger: "before_arrival", offsetDays: 7, amount: { kind: "remainder" } }],
  );
  const houses = new Map<string, HouseTerms>();
  for (const p of places) {
    const { cleaningMinor, cityTaxMinor } = CHARGES[p.key]!;
    const cleaning: StayFee = {
      ...{ id: "cleaning", kind: "cleaning", name: null, amountMinor: cleaningMinor, per: "stay" },
      ...{ includedGuests: null, minNights: null, maxNights: null },
    };
    houses.set(p.id, {
      fees: cleaningMinor > 0 ? [cleaning] : [],
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: cityTaxMinor, cityTaxMaxNights: 7 },
      extras: EXTRAS[p.listing.kind].map((e) => ({ ...e, id: Id.next() })),
      plan: guestHouses.includes(p.id) ? atTheDesk : homes,
    });
  }
  return { houses, plans: [homes, ...(guestHouses.length > 0 ? [atTheDesk] : []), bookingCom] };
}

/** What a stay costs and how it is paid, as the host set it up; less for a long stay as well. */
export async function seedTerms(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  orgId: string,
  places: readonly PlacedProperty[],
): Promise<Map<string, HouseTerms>> {
  const pricing = new DrizzlePricingDefaultsRepository(tx);
  const engine = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
  const plans = new DrizzlePaymentPlanRepository(tx, orgId);
  const terms = termsOf(places);
  for (const plan of terms.plans) await plans.save(plan);
  await plans.setHowToPay(HOW_TO_PAY);
  for (const [propertyId, { fees, taxes, extras }] of terms.houses) {
    const discounts = { ...DEFAULT_PRICING.discounts, weeklyBps: 800, monthlyBps: 2_000 };
    await pricing.save(propertyId, { ...DEFAULT_PRICING, discounts, fees });
    await engine.saveSettings(propertyId, { taxes });
    for (const extra of extras) await engine.saveExtra({ ...extra, propertyId, active: true });
  }
  return terms.houses;
}

// ---- what became of it ------------------------------------------------------------------------------

/** The rows of many stays, written in a few statements at the end. */
export interface Books {
  terms: Array<typeof schema.bookingTerms.$inferInsert>;
  folios: Array<typeof schema.folio.$inferInsert>;
  lines: Array<typeof schema.folioLine.$inferInsert>;
  payments: Array<typeof schema.payment.$inferInsert>;
  instalments: Array<typeof schema.paymentSchedule.$inferInsert>;
  tries: Array<typeof schema.paymentAttempt.$inferInsert>;
  cards: Array<typeof schema.paymentInstrument.$inferInsert>;
  deposits: Array<typeof schema.deposit.$inferInsert>;
}

interface Now {
  orgId: string;
  /** The host, who takes the money at the desk and decides about lamps. */
  userId: string;
  today: LocalDate;
  nowMs: number;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const at = (day: LocalDate | string, time: string): number =>
  localToInstant(day.toString(), time, ZONE);

interface Paid {
  method: "card" | "cash" | "bank_transfer";
  amountMinor: number;
  ms: number;
  /** Through the card processor, and not on the host's own terminal. */
  online?: boolean;
  by?: string;
  reason?: string;
  refundOf?: string;
}

/** The bill of a stay. */
function openFolio(books: Books, orgId: string, s: SeededStay, openedMs: number) {
  const folioId = Id.next();
  books.folios.push({
    ...{ id: folioId, orgId, propertyId: s.place.id, bookingId: s.bookingId, currency: CURRENCY },
    createdAt: iso(openedMs),
  });
  return {
    charge(
      line: { kind: string; description: string; date: string; amountMinor: number },
      postingKey: string | null = null,
      ms = openedMs,
    ): void {
      books.lines.push({
        ...{ id: Id.next(), orgId, folioId, ...line, postingKey },
        createdAt: iso(ms),
      });
    },
    pay({ ms, online, by, ...p }: Paid): { id: string; amountMinor: number } {
      const id = Id.next();
      books.payments.push({
        ...{ id, orgId, folioId, ...p, receivedAt: iso(ms) },
        ...(online ? { providerRef: ref(id) } : {}),
        ...(by ? { createdBy: by } : {}),
        ...(p.refundOf ? { state: "refunded" as const } : {}),
      });
      return { id, amountMinor: p.amountMinor };
    },
  };
}
type Folio = ReturnType<typeof openFolio>;

/** The cards guests left; the last four digits are those of cards for trying things out. */
const CARDS = [
  { cardType: "visa", maskedNumber: "**** 4242", expiry: "11/2029" },
  { cardType: "mastercard", maskedNumber: "**** 5454", expiry: "03/2028" },
  { cardType: "visa", maskedNumber: "**** 1111", expiry: "08/2027" },
  { cardType: "amex", maskedNumber: "**** 0005", expiry: "06/2030" },
] as const;
const CARD_KEPT_DAYS = 30;

/** Everything about the money of one stay that was booked with the host. */
interface Account {
  s: SeededStay;
  folio: Folio;
  /** How they pay: with the card they left, by transfer, or at the desk. */
  way: "card" | "transfer" | "desk";
  bookedMs: number;
  bookedOn: string;
  arrival: string;
  departure: string;
  /** Up to when things have happened: now, or when they cancelled. */
  untilMs: number;
}

/**
 * Whoever books with the host agrees to the terms of the place: what the stay costs altogether, and
 * when which part of it is due. Paid on the day, but for the few with a story.
 */
export function bookedWithUs(
  books: Books,
  s: SeededStay,
  house: HouseTerms,
  { orgId, userId, today, nowMs }: Now,
  i: number,
): void {
  const { bookingId } = s;
  const live = s.cancelled === null;
  const bookedMs = nowMs - s.booked * 60_000;
  const bookedOn = localTime(bookedMs, ZONE).date;
  const [arrival, departure] = [s.from, s.from + s.nights].map((n) => today.plusDays(n).toString());
  const rules = rulesOf(house.plan);
  const extras: BookedExtra[] = house.extras
    .filter((_, k) => i % ONE_IN.extra === 0 && k === (i / ONE_IN.extra) % house.extras.length)
    .map(({ id, name, priceMinor, per }) => ({
      ...{ key: id, extra: { id, name, priceMinor, per }, quantity: 1 },
    }));
  const { fees, taxes } = house;
  books.terms.push({
    ...{ bookingId, orgId, pets: 0, fees, waived: [], extras, taxes, rules, askGuest: true },
    ...{ cancellation: parsePolicy(undefined), createdAt: iso(bookedMs), updatedAt: iso(bookedMs) },
  });
  const folio = openFolio(books, orgId, s, bookedMs);
  const charges = chargeLines(
    stayCharges({
      ...{ currency: CURRENCY, nightsMinor: s.nightsMinor, nights: s.nights, fees, extras, taxes },
      party: { adults: s.adults, children: s.children, pets: 0 },
    }),
    extras,
  );
  // nobody cleans up after a stay that was cancelled
  for (const { key, ...line } of live ? charges : [])
    folio.charge({ ...line, date: arrival! }, `stay:${bookingId}:${key}`);
  const totalMinor = charges.reduce((n, l) => n + l.amountMinor, s.nightsMinor);
  const byTransfer = ["waits", "to_send"].includes(s.money ?? "");
  const account: Account = {
    ...{ s, folio, bookedMs, bookedOn, arrival: arrival!, departure: departure! },
    untilMs: s.cancelled === null ? nowMs : nowMs - s.cancelled * 60_000,
    way:
      house.plan.deposit === null
        ? "desk"
        : byTransfer || (!s.money && i % ONE_IN.transfer === 1)
          ? "transfer"
          : "card",
  };
  if (account.way !== "transfer" && s.from + s.nights + CARD_KEPT_DAYS >= 0)
    books.cards.push({
      ...{ id: Id.next(), orgId, bookingId, type: "saved_card", ...CARDS[i % CARDS.length]! },
      providerTokenRef: s.money === "refused" ? CARD.refused : CARD.good,
      createdAt: iso(bookedMs),
    });
  if (account.way === "desk") {
    const ms = at(arrival!, COMES);
    if (live && ms <= nowMs)
      folio.pay({ method: i % 2 ? "card" : "cash", amountMinor: totalMinor, ms, by: userId });
    return;
  }
  const paid = instalments(books, account, orgId, { rules, totalMinor });
  if (s.money === "sorry") {
    const day = today.plusDays(s.from + 1).toString();
    const back = { reason: SORRY.why, by: userId, ms: at(day, "10:20") };
    const line = { kind: "adjustment", description: SORRY.why, date: day };
    folio.charge({ ...line, amountMinor: -SORRY.minor }, null, back.ms);
    const refundOf = paid.at(-1)!.id;
    folio.pay({ ...back, method: "card", amountMinor: -SORRY.minor, refundOf, online: true });
  }
  // a card gets back what was paid with it; whoever paid by transfer waits for somebody here
  if (!live && account.way === "card")
    for (const p of paid)
      folio.pay({
        ...{ method: "card", amountMinor: -p.amountMinor, refundOf: p.id, online: true },
        ms: account.untilMs + 60_000,
      });
  damageDeposit(books, account, orgId, { terms: house.plan.deposit!, userId, live });
}

/** What the plan asks for: paid when they booked or on its day, and followed up where it was not. */
function instalments(
  books: Books,
  a: Account,
  orgId: string,
  { rules, totalMinor }: { rules: ReturnType<typeof rulesOf>; totalMinor: number },
): Array<{ id: string; amountMinor: number }> {
  const { s, way, bookedMs, bookedOn, arrival, untilMs } = a;
  const agreed = planPayments({ rules, totalMinor, currency: CURRENCY, arrival, bookedOn });
  const paid: Array<{ id: string; amountMinor: number }> = [];
  // what falls due on one day is paid in one go
  for (const dueOn of new Set(agreed.map((x) => x.dueOn))) {
    const together = agreed.filter((x) => x.dueOn === dueOn);
    const amountMinor = together.reduce((n, x) => n + x.amountMinor, 0);
    const first = dueOn === bookedOn;
    const dueMs = first ? bookedMs : at(dueOn, MORNING);
    const ms = way === "card" ? dueMs : dueMs + TRANSFER;
    const owes = s.money === "waits" || (s.money === "refused" && !first);
    const payment =
      owes || ms > untilMs
        ? null
        : a.folio.pay(
            way === "card"
              ? { method: "card", amountMinor, ms, online: true }
              : { method: "bank_transfer", amountMinor, ms },
          );
    if (payment) paid.push(payment);
    // a transfer, and what was paid at the checkout, leave nothing that is asked for
    if (payment && (first || way === "transfer")) continue;
    for (const x of together) {
      const id = Id.next();
      const followed = payment ? NOTHING_DONE : chase(x, a);
      const [triedAt, askedAt] = [followed.tries.at(-1), followed.asks.at(-1)];
      const told = LocalDate.parse(dueOn).minusDays(3);
      const heard = way === "card" && !first && told.toString() > bookedOn;
      books.instalments.push({
        ...{ id, orgId, bookingId: s.bookingId, ...x, currency: CURRENCY },
        state: payment ? "paid" : s.cancelled === null ? "scheduled" : "cancelled",
        createdAt: iso(bookedMs),
        ...(payment ? { paymentId: payment.id, settledAt: iso(ms) } : {}),
        ...(!payment && s.cancelled !== null ? { settledAt: iso(untilMs) } : {}),
        ...(heard && at(told, MORNING) <= untilMs
          ? { toldFor: dueOn, toldMinor: x.amountMinor }
          : {}),
        ...(triedAt === undefined
          ? {}
          : { attempts: followed.tries.length, lastError: REFUSAL, triedAt: iso(triedAt) }),
        ...(askedAt === undefined ? {} : { asks: followed.asks.length, askedAt: iso(askedAt) }),
      });
      for (const [n, tried] of followed.tries.entries())
        books.tries.push({
          ...{ id: Id.next(), orgId, scheduleId: id, bookingId: s.bookingId, currency: CURRENCY },
          ...{ amountMinor: x.amountMinor, provider: "fake", intentRef: ref(`${id}:${String(n)}`) },
          ...{ state: "failed", failure: REFUSAL, source: "auto" },
          ...{ createdAt: iso(tried), settledAt: iso(tried + 2_000) },
        });
    }
  }
  return paid;
}

const NOTHING_DONE: { tries: number[]; asks: number[] } = { tries: [], asks: [] };

/** When the job has tried the card they left, and written to them, since an amount fell due. */
function chase(x: { dueOn: string; amountMinor: number }, a: Account): typeof NOTHING_DONE {
  const { bookedOn, bookedMs } = a;
  const tries: number[] = [];
  const asks: number[] = [];
  const dayOf = (ms: number | undefined) => (ms === undefined ? null : localTime(ms, ZONE).date);
  let ms =
    x.dueOn === bookedOn ? firstAfter(bookedMs + 20 * 60_000, NIGHT, ZONE) : at(x.dueOn, MORNING);
  while (ms <= a.untilMs) {
    const today = localTime(ms, ZONE).date;
    const next = (): ReturnType<typeof nextSteps> =>
      nextSteps(
        {
          ...{ ...x, bookedOn, card: a.way === "card", write: true, told: null },
          ...{ tries: tries.length, triedOn: dayOf(tries.at(-1)) },
          ...{ refusal: tries.length > 0 ? REFUSAL : null },
          ...{ asks: asks.length, askedOn: dayOf(asks.at(-1)) },
        },
        today,
      );
    if (next().chargeOn === today) tries.push(ms);
    if (next().askOn === today) asks.push(ms);
    ms = at(LocalDate.parse(today).plusDays(1), MORNING);
  }
  return { tries, asks };
}

/** Taken from the card when its day comes, or left in cash with whoever opens the door. */
function damageDeposit(
  books: Books,
  a: Account,
  orgId: string,
  i: { terms: NonNullable<PaymentPlan["deposit"]>; userId: string; live: boolean },
): void {
  const { s, folio, arrival, departure, bookedMs, untilMs } = a;
  const id = Id.next();
  const keptCard = a.way === "card";
  const { opensOn, how, holdsUntil, returnOn } = planDeposit({
    ...{ terms: i.terms, arrival, departure, today: a.bookedOn, canHold: true, keptCard },
  });
  const [takenMs, backMs] = keptCard
    ? [Math.max(bookedMs + 5 * 60_000, at(opensOn, MORNING)), at(returnOn, EVENING)]
    : [at(arrival, COMES), at(departure, LEAVES)];
  const [taken, back] = [takenMs <= untilMs, backMs <= untilMs];
  const kept = back && s.money === "broken" ? LAMP : null;
  const asked = Math.max(bookedMs + 20 * 60_000, at(opensOn, MORNING));
  const left = {
    heldAt: iso(takenMs),
    ...(keptCard
      ? { how, holdsUntil, providerRef: ref(id) }
      : { how: "hand" as const, method: "cash" as const }),
  };
  const row: Books["deposits"][number] = {
    ...{ id, orgId, bookingId: s.bookingId, currency: CURRENCY, ...i.terms },
    ...{ createdAt: iso(bookedMs), ...(taken ? left : {}) },
    state: taken ? "held" : i.live ? "asked" : "waived",
    ...(!keptCard && !taken && asked <= untilMs ? { asks: 1, askedAt: iso(asked) } : {}),
    ...(i.live ? {} : { settledAt: iso(untilMs) }),
  };
  if (back)
    Object.assign(row, {
      ...{ state: "returned", settledAt: iso(backMs) },
      ...(keptCard && how === "charge" ? { refundRef: ref(`${id}:back`) } : {}),
      ...(keptCard ? {} : { settledBy: i.userId }),
    });
  if (kept) {
    const [reason, ms] = [kept.why, at(departure, "14:10")];
    const line = { kind: "damage", description: reason, date: departure, amountMinor: kept.minor };
    folio.charge(line, `damage:${id}`, ms);
    const payment = folio.pay({
      ...{ method: "card", amountMinor: kept.minor, ms, reason, by: i.userId },
    });
    // it stands on what the deposit was taken with, so that some of it can still go back
    books.payments.at(-1)!.providerRef = ref(id);
    Object.assign(row, {
      ...{ state: "part_kept", damageMinor: kept.minor, keptMinor: kept.minor, reason },
      ...{ paymentId: payment.id, settledBy: i.userId, settledAt: iso(ms) },
    });
  }
  books.deposits.push(row);
}

/** Booking.com's guests pay at the place, and the last few have not yet. */
function atThePlace(books: Books, stays: readonly SeededStay[], now: Now): void {
  const here = stays
    .filter((s) => s.soldBy === "BookingCom" && s.cancelled === null && s.from < 0 && !s.absent)
    .sort((a, b) => b.from + b.nights - (a.from + a.nights))
    .slice(STILL_OWE);
  for (const [i, s] of here.entries())
    openFolio(books, now.orgId, s, now.nowMs - s.booked * 60_000).pay({
      ...{ method: i % ONE_IN.cash === 0 ? "cash" : "card", amountMinor: s.nightsMinor },
      ...{ ms: at(now.today.plusDays(s.from), COMES), by: now.userId },
    });
}

/** The money of every guest who pays the host, up to this minute. */
export function moneyOfGuests(
  stays: readonly SeededStay[],
  houses: ReadonlyMap<string, HouseTerms>,
  now: Now,
): Books {
  const books: Books = {
    ...{ terms: [], folios: [], lines: [], payments: [], instalments: [], tries: [] },
    ...{ cards: [], deposits: [] },
  };
  atThePlace(books, stays, now);
  for (const [i, s] of stays.filter((x) => x.soldBy === "direct").entries())
    bookedWithUs(books, s, houses.get(s.place.id)!, now, i);
  return books;
}

export async function writeBooks(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  books: Books,
): Promise<void> {
  const sealed = new Map<string, string>();
  for (const token of Object.values(CARD)) sealed.set(token, await c.crypto.seal(token));
  const cards = books.cards.map((card) => ({
    ...card,
    providerTokenRef: sealed.get(card.providerTokenRef!)!,
  }));
  for (const some of chunks(books.terms)) await tx.insert(schema.bookingTerms).values(some);
  for (const some of chunks(books.folios)) await tx.insert(schema.folio).values(some);
  for (const some of chunks(books.lines)) await tx.insert(schema.folioLine).values(some);
  for (const some of chunks(books.payments)) await tx.insert(schema.payment).values(some);
  for (const some of chunks(books.instalments))
    await tx.insert(schema.paymentSchedule).values(some);
  for (const some of chunks(books.tries)) await tx.insert(schema.paymentAttempt).values(some);
  for (const some of chunks(cards)) await tx.insert(schema.paymentInstrument).values(some);
  for (const some of chunks(books.deposits)) await tx.insert(schema.deposit).values(some);
}
