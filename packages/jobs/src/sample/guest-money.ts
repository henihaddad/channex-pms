import {
  DEPOSIT_DAYS,
  Id,
  LocalDate,
  localToInstant,
  nextAskOn,
  nextChargeOn,
  NOTICE_DAYS,
  OUR_CHARGES,
  planDeposit,
  planPayments,
  READY_PLANS,
  type Instalment,
  type PaymentPlan,
} from "@pms/core";
import { DrizzlePaymentPlanRepository, schema, type Tx } from "@pms/db";
import { chunked } from "./bulk.js";
import { SAMPLE_ZONE } from "./data.js";
import { REFUSED_CARD } from "./sandbox.js";
import type { SeededBooking } from "./workspace.js";

/** When the hourly job charges cards and writes to guests in the morning (spec 10 §10.4d). */
const MORNING = "09:15";
const DOOR = "15:00";
const HOUR = 3_600_000;
const DEPOSIT_MINOR = 20_000;

/** The two ways guests pay here: their own guests in two parts, Booking.com's a week before. */
const plans = (): { direct: PaymentPlan; bookingCom: PaymentPlan } => {
  const everywhere = { propertyIds: [], enabled: true, currency: "EUR" };
  return {
    direct: {
      ...everywhere,
      id: Id.next(),
      name: "Booked with us",
      parts: READY_PLANS.part_now,
      keepCard: true,
      deposit: { amountMinor: DEPOSIT_MINOR, ...DEPOSIT_DAYS },
      channels: ["direct"],
      position: 0,
    },
    bookingCom: {
      ...everywhere,
      id: Id.next(),
      name: "Booking.com, a week before",
      parts: [{ trigger: "before_arrival", offsetDays: 7, amount: { kind: "remainder" } }],
      keepCard: false,
      deposit: null,
      channels: ["booking_com"],
      position: 1,
    },
  };
};

/** City tax per adult and night, the first seven nights (Lisbon 4, Porto 3, elsewhere 2 euros). */
const cityTaxMinor = (s: SeededBooking["stay"]): number =>
  (s.listing.city === "Lisbon" ? 400 : s.listing.city === "Porto" ? 300 : 200) *
  s.adults *
  Math.min(7, s.arrival.daysUntil(s.departure));

const EXTRAS = [
  { name: "Airport pick-up", amountMinor: 3_500, on: "arrival" },
  null,
  { name: "Late check-out until 14:00", amountMinor: 3_000, on: "departure" },
  null,
] as const;

const CARDS = [
  { cardType: "visa", maskedNumber: "**** 4242", expiry: "11/29" },
  { cardType: "mastercard", maskedNumber: "**** 5454", expiry: "03/28" },
  { cardType: "visa", maskedNumber: "**** 0341", expiry: "08/27" },
  { cardType: "amex", maskedNumber: "**** 0005", expiry: "06/30" },
] as const;

const isDirect = (b: SeededBooking) => b.stay.channel.name === "direct";
const isBookingCom = (b: SeededBooking) => b.stay.channel.name === "Booking.com";

/**
 * The few guests with a story of their own (spec 12 §12.3b). Everybody else paid when they should
 * have, which is what makes these stand out on Today, in Financials and on the plans page.
 */
interface Stories {
  /** Their bank refuses the kept card for the second part. */
  refused?: string;
  /** Asked twice for a stay that begins in days. */
  waiting?: string;
  /** In the house, asked three times: a person's turn. */
  unpaid?: string;
  /** In the house, and only the city tax is open. */
  taxOpen?: string;
  /** Left a lamp in pieces: part of the deposit was kept. */
  broken?: string;
  /** Had no hot water one evening and got some money back. */
  sorry?: string;
}

function pickStories(bookings: readonly SeededBooking[], today: LocalDate): Stories {
  const live = bookings.filter((b) => !b.stay.cancelled && !b.stay.never);
  const taken = new Set<string>();
  /** The stay closest to the day that suits the story best. */
  const nearest = (
    who: (b: SeededBooking) => boolean,
    day: (b: SeededBooking) => number,
    best: number,
  ): string | undefined => {
    const [hit] = live
      .filter((b) => !taken.has(b.id) && who(b))
      .sort((a, b) => Math.abs(day(a) - best) - Math.abs(day(b) - best) || (a.id < b.id ? -1 : 1));
    if (hit) taken.add(hit.id);
    return hit?.id;
  };
  const arrivesIn = (b: SeededBooking) => today.daysUntil(b.stay.arrival);
  const leftAgo = (b: SeededBooking) => b.stay.departure.daysUntil(today);
  const lead = (b: SeededBooking) => b.stay.bookedOn.daysUntil(b.stay.arrival);
  const inHouse = (b: SeededBooking) => arrivesIn(b) < 0 && leftAgo(b) < 0;
  const found = {
    refused: nearest(
      (b) => isDirect(b) && lead(b) > 31 && arrivesIn(b) > 7 && arrivesIn(b) < 29,
      arrivesIn,
      26,
    ),
    waiting: nearest(
      (b) => isBookingCom(b) && lead(b) > 8 && arrivesIn(b) > 0 && arrivesIn(b) < 6,
      arrivesIn,
      3,
    ),
    unpaid: nearest((b) => isBookingCom(b) && lead(b) > 8 && inHouse(b), arrivesIn, -2),
    taxOpen: nearest((b) => !isDirect(b) && inHouse(b), arrivesIn, -1),
    broken: nearest((b) => isDirect(b) && leftAgo(b) > 2, leftAgo, 6),
    sorry: nearest((b) => isDirect(b) && leftAgo(b) > 2, leftAgo, 12),
  };
  return Object.fromEntries(Object.entries(found).filter(([, id]) => id));
}

/**
 * The days on which the hourly job would have tried the kept card and written to the guest since a
 * payment fell due: the product's own rules, so that what comes next follows from what is here.
 */
function chase(
  since: string,
  until: LocalDate,
  hasCard: boolean,
): { tries: string[]; asks: string[] } {
  const tries: string[] = [];
  const asks: string[] = [];
  for (let d = LocalDate.parse(since); !d.isAfter(until); d = d.plusDays(1)) {
    const day = d.toString();
    const has = (next: string | null) => next !== null && next <= day;
    const lastTryOn = tries.at(-1) ?? null;
    if (hasCard && has(nextChargeOn({ since, refusals: tries.length, lastTryOn }))) tries.push(day);
    const lastAskOn = asks.at(-1) ?? null;
    if ((!hasCard || tries.length > 0) && has(nextAskOn({ since, asks: asks.length, lastAskOn })))
      asks.push(day);
  }
  return { tries, asks };
}

/**
 * What guests paid, when and how (spec 12 §12.3b): each stay follows its plan as if the jobs had
 * been running all along. Written in bulk, a few statements for a year of stays.
 */
export async function sampleGuestMoney(
  tx: Tx,
  orgId: string,
  bookings: readonly SeededBooking[],
  at: { today: LocalDate; nowMs: number; rand: () => number },
): Promise<void> {
  const { today, nowMs, rand } = at;
  const by = plans();
  const repo = new DrizzlePaymentPlanRepository(tx, orgId);
  await repo.save(by.direct);
  await repo.save(by.bookingCom);
  await repo.setHowToPay(
    "Bank transfer to Sample Homes\nIBAN PT50 0002 0123 1234 5678 9015 4\nPlease write your booking reference with it.",
  );

  const folios: Array<typeof schema.folio.$inferInsert> = [];
  const lines: Array<typeof schema.folioLine.$inferInsert> = [];
  const payments: Array<typeof schema.payment.$inferInsert> = [];
  const refunds: Array<typeof schema.payment.$inferInsert> = [];
  const parts: Array<typeof schema.paymentSchedule.$inferInsert> = [];
  const tries: Array<typeof schema.paymentAttempt.$inferInsert> = [];
  const letters: Array<typeof schema.paymentRequest.$inferInsert> = [];
  const cards: Array<typeof schema.paymentInstrument.$inferInsert> = [];
  const deposits: Array<typeof schema.deposit.$inferInsert> = [];

  const iso = (ms: number) => new Date(Math.min(ms, nowMs - 60_000)).toISOString();
  const morning = (day: string) => localToInstant(day, MORNING, SAMPLE_ZONE);
  /** The last day whose morning round is over. */
  const until = morning(today.toString()) <= nowMs ? today : today.minusDays(1);
  const story = pickStories(bookings, today);
  let guest = 0;

  for (const b of bookings) {
    const s = b.stay;
    const direct = isDirect(b);
    const plan = direct ? by.direct : isBookingCom(b) ? by.bookingCom : null;
    // a guest who arrives this afternoon pays the city tax this afternoon
    const here =
      !s.never &&
      (s.arrival.isBefore(today) ||
        (s.arrival.equals(today) && localToInstant(today.toString(), DOOR, SAMPLE_ZONE) <= nowMs));
    if (s.cancelled ? !direct : !plan && !here) continue;

    const folioId = Id.next();
    folios.push({
      id: folioId,
      orgId,
      propertyId: s.propertyId,
      bookingId: b.id,
      currency: "EUR",
      createdAt: b.bookedAt,
    });
    const line = (kind: string, description: string, date: LocalDate, amountMinor: number) =>
      lines.push({
        id: Id.next(),
        orgId,
        folioId,
        kind,
        description,
        date: date.toString(),
        amountMinor,
      });
    const pay = (
      p: Pick<typeof schema.payment.$inferInsert, "method" | "amountMinor"> & {
        ms: number;
        online?: boolean;
        reason?: string;
      },
    ): string => {
      const id = Id.next();
      payments.push({
        id,
        orgId,
        folioId,
        method: p.method,
        amountMinor: p.amountMinor,
        state: "captured",
        receivedAt: iso(p.ms),
        ...(p.online ? { providerRef: `sample:${id}` } : {}),
        ...(p.reason ? { reason: p.reason } : {}),
      });
      return id;
    };
    const bookedMs = Date.parse(b.bookedAt);

    if (s.cancelled) {
      // paid by bank transfer, then cancelled in time: nothing knows where to send it back
      pay({
        method: "bank_transfer",
        amountMinor: Math.round((b.totalMinor * 3) / 10),
        ms: bookedMs + 26 * HOUR,
      });
      continue;
    }

    let billMinor = b.totalMinor;
    if (direct) {
      const extra = EXTRAS[guest % EXTRAS.length];
      if (extra) {
        line("extra", extra.name, s[extra.on], extra.amountMinor);
        billMinor += extra.amountMinor;
      }
    }
    const tax = cityTaxMinor(s);
    if (direct || here) line("tourist_tax", OUR_CHARGES.tourist_tax, s.arrival, tax);
    // on the own site it is in the price; a channel's guest pays it at the door
    if (direct) billMinor += tax;

    // ---- what the plan asks for ----------------------------------------------------------------
    const card = direct ? CARDS[guest++ % CARDS.length]! : null;
    const bookedOn = s.bookedOn.toString();
    const agreed: Instalment[] = planPayments({
      plan,
      totalMinor: billMinor,
      currency: "EUR",
      arrival: s.arrival.toString(),
      bookedOn,
      paymentCollect: s.channel.collect,
    });
    const letter = (kind: "ask" | "notice" | "deposit", amountMinor: number, ms: number) =>
      letters.push({
        id: Id.next(),
        orgId,
        bookingId: b.id,
        kind,
        amountMinor,
        currency: "EUR",
        createdAt: iso(ms),
      });
    let lastPaid: { id: string; amountMinor: number } | null = null;
    // what falls due on one day is asked for, and paid, in one go
    for (const dueOn of new Set(agreed.map((i) => i.dueOn))) {
      const together = agreed.filter((i) => i.dueOn === dueOn);
      const amountMinor = together.reduce((n, i) => n + i.amountMinor, 0);
      const atBooking = dueOn === bookedOn;
      const due = LocalDate.parse(dueOn);
      // who never came never answered either
      const late =
        s.never || ([story.refused, story.waiting, story.unpaid].includes(b.id) && !atBooking);
      if (card && !atBooking) {
        const told = due.minusDays(NOTICE_DAYS);
        if (told.isAfter(s.bookedOn) && !told.isAfter(until))
          letter("notice", amountMinor, morning(told.toString()));
      }
      let paymentId: string | null = null;
      let settledAt: string | null = null;
      if (late && !due.isAfter(until)) {
        const c = chase(dueOn, until, card !== null);
        for (const day of c.tries) {
          const id = Id.next();
          tries.push({
            id,
            orgId,
            bookingId: b.id,
            amountMinor,
            currency: "EUR",
            provider: "sample",
            intentRef: `sample:${id}`,
            state: "failed",
            failure: "insufficient_funds",
            source: "auto",
            createdAt: iso(morning(day)),
            settledAt: iso(morning(day) + 2_000),
          });
        }
        for (const day of c.asks)
          letter("ask", amountMinor, Math.max(bookedMs + 60_000, morning(day) + 5_000));
      } else if (!late && (atBooking || !due.isAfter(until))) {
        const asked = atBooking ? bookedMs + 60_000 : morning(dueOn);
        if (!card) letter("ask", amountMinor, asked);
        // whoever is asked this morning has not answered yet
        if (card || !due.equals(today)) {
          const ms = card
            ? atBooking
              ? bookedMs
              : asked
            : asked + Math.floor((1 + rand() * 8) * HOUR);
          paymentId = pay({ method: "card", amountMinor, ms, online: true });
          settledAt = iso(ms);
          lastPaid = { id: paymentId, amountMinor };
        }
      }
      for (const i of together)
        parts.push({
          id: Id.next(),
          orgId,
          bookingId: b.id,
          ruleId: i.planId,
          name: i.name,
          terms: i.terms,
          position: i.position,
          dueOn,
          amountMinor: i.amountMinor,
          currency: "EUR",
          state: paymentId ? "paid" : "scheduled",
          paymentId,
          settledAt,
          createdAt: b.bookedAt,
        });
    }

    // ---- at the door ---------------------------------------------------------------------------
    if (!direct && here && story.taxOpen !== b.id && story.unpaid !== b.id)
      pay({
        method: rand() < 0.8 ? "card" : "cash",
        amountMinor: tax,
        ms: localToInstant(s.arrival.toString(), DOOR, SAMPLE_ZONE) + Math.floor(rand() * 5 * HOUR),
      });
    if (!card) continue;

    // ---- the card they let us keep, and their deposit ------------------------------------------
    if (agreed.length > 1 && !s.departure.plusDays(30).isBefore(today))
      cards.push({
        id: Id.next(),
        orgId,
        bookingId: b.id,
        type: "card",
        ...card,
        provider: "sample",
        customerRef: `sample:customer:${b.id}`,
        providerTokenRef: `sample:card:${story.refused === b.id ? `${REFUSED_CARD}:` : ""}${b.id}`,
        consentAt: b.bookedAt,
        createdAt: b.bookedAt,
      });
    const terms = { ...DEPOSIT_DAYS };
    const stay = { arrival: s.arrival.toString(), departure: s.departure.toString() };
    const opens = s.arrival.minusDays(terms.opensDaysBefore);
    const left = opens.isBefore(s.bookedOn) ? s.bookedOn : opens;
    const heldMs = Math.max(bookedMs, morning(left.toString()) + 4 * HOUR);
    const held = heldMs < nowMs;
    const { how, returnOn } = planDeposit({
      terms,
      ...stay,
      today: left.toString(),
      canHold: true,
    });
    const over = held && !LocalDate.parse(returnOn).isAfter(until);
    const broken = story.broken === b.id;
    const depositId = Id.next();
    // nobody is asked before they have booked
    if (!left.isAfter(until))
      letter("deposit", DEPOSIT_MINOR, Math.max(bookedMs + 60_000, morning(left.toString())));
    deposits.push({
      id: depositId,
      orgId,
      bookingId: b.id,
      amountMinor: DEPOSIT_MINOR,
      currency: "EUR",
      ...terms,
      createdAt: b.bookedAt,
      state: !held ? "asked" : !over ? "held" : broken ? "part_kept" : "returned",
      ...(held ? { how, providerRef: `sample:${depositId}`, heldAt: iso(heldMs), returnOn } : {}),
      ...(over ? { settledAt: iso(morning(returnOn)) } : {}),
      ...(over && broken ? { keptMinor: 4_500, damageMinor: 4_500, reason: LAMP } : {}),
    });
    if (over && broken) {
      lines.push({
        id: Id.next(),
        orgId,
        folioId,
        kind: "damage",
        description: LAMP,
        date: returnOn,
        amountMinor: 4_500,
        postingKey: `damage:${depositId}`,
      });
      pay({
        method: "card",
        amountMinor: 4_500,
        ms: morning(returnOn),
        online: true,
        reason: LAMP,
      });
    }
    if (story.sorry === b.id && lastPaid) {
      line("adjustment", COLD, s.arrival.plusDays(1), -SORRY_MINOR);
      const id = Id.next();
      refunds.push({
        id,
        orgId,
        folioId,
        method: "card",
        amountMinor: -SORRY_MINOR,
        state: "refunded",
        receivedAt: iso(morning(s.arrival.plusDays(1).toString()) + 2 * HOUR),
        providerRef: `sample:${id}`,
        refundOf: lastPaid.id,
        reason: COLD,
      });
    }
  }

  await chunked(folios, 300, (x) => tx.insert(schema.folio).values(x));
  await chunked(lines, 300, (x) => tx.insert(schema.folioLine).values(x));
  await chunked(payments, 300, (x) => tx.insert(schema.payment).values(x));
  await chunked(refunds, 300, (x) => tx.insert(schema.payment).values(x));
  await chunked(parts, 300, (x) => tx.insert(schema.paymentSchedule).values(x));
  await chunked(tries, 300, (x) => tx.insert(schema.paymentAttempt).values(x));
  await chunked(letters, 300, (x) => tx.insert(schema.paymentRequest).values(x));
  await chunked(cards, 300, (x) => tx.insert(schema.paymentInstrument).values(x));
  await chunked(deposits, 300, (x) => tx.insert(schema.deposit).values(x));
}

const LAMP = "Bedside lamp broken";
const COLD = "No hot water on the first evening";
const SORRY_MINOR = 4_000;
