import { FakeClock, Id, planAfterCheckout } from "@pms/core";
import { asSystem, DrizzlePaymentRuleRepository, schema, type Tx } from "@pms/db";
import {
  askForPayment,
  bookQuote,
  draftQuote,
  linkOpened,
  offerOpened,
  payRequest,
  paymentUrl,
  quoteUrl,
  recomputeAvailability,
  saveQuote,
  sendPaymentLink,
  sendQuote,
  systemRunner,
} from "@pms/jobs";
import {
  dayFrom,
  freeNights,
  listingOf,
  nightsOf,
  staysOf,
  type Kit,
  type Listing,
  type MadeBooking,
} from "./showcase-kit.js";

/** The taxes of the booking site's settings, as the checkout puts them on a direct bill. */
export const SHOWCASE_TAXES = {
  vatBps: 600,
  cityTaxPerPersonNightMinor: 200,
  cityTaxMaxNights: 7,
} as const;

type Method = "card" | "cash" | "bank_transfer" | "virtual_card";

/** A direct guest pays this much on booking, and the rest two weeks before arriving. */
const DEPOSIT_PERCENT = 30;

function taxesOf(b: MadeBooking): { vat: number; city: number } {
  const nights = Object.keys(b.nightly).length;
  return {
    vat: Math.round((nightsOf(b) * SHOWCASE_TAXES.vatBps) / 10_000),
    city:
      b.adults *
      Math.min(nights, SHOWCASE_TAXES.cityTaxMaxNights) *
      SHOWCASE_TAXES.cityTaxPerPersonNightMinor,
  };
}

/**
 * Who has paid what. A channel that collects by itself leaves nothing to write down; a guest of
 * Booking.com pays at the door; a direct guest pays a deposit and then the rest, by the payment
 * rules. A handful of stays are left partly open, because every host has those.
 */
export async function seedPayments(k: Kit): Promise<void> {
  const folios: Array<typeof schema.folio.$inferInsert> = [];
  const lines: Array<typeof schema.folioLine.$inferInsert> = [];
  const payments: Array<typeof schema.payment.$inferInsert> = [];
  const plans: Array<{ stay: MadeBooking; total: number; paid: number; rest: string | null }> = [];
  const today = k.today.toString();
  const rules = await asSystem(k.db, k.orgId, (tx) =>
    new DrizzlePaymentRuleRepository(tx, k.orgId).listRules(),
  );
  const planOf = (b: MadeBooking, total: number, paid: number) =>
    planAfterCheckout({
      rules,
      totalMinor: total,
      currency: "EUR",
      propertyId: b.propertyId,
      channel: "direct",
      arrival: b.arrival,
      bookedOn: b.bookedOn,
      paidMinor: paid,
    });
  // the last stays of Booking.com that ended: one was never paid, two only in part
  const open = new Set(
    staysOf(k, (b) => b.channel === "BookingCom" && b.departure <= today)
      .sort((a, b) => b.departure.localeCompare(a.departure))
      .slice(1, 4)
      .map((b) => b.id),
  );

  for (const b of staysOf(k, (x) => x.channel !== "AirBNB")) {
    const folioId = Id.next();
    const line = (kind: string, description: string, amountMinor: number) =>
      lines.push({
        id: Id.next(),
        orgId: k.orgId,
        folioId,
        kind,
        description,
        date: b.arrival,
        amountMinor,
      });
    const pay = (method: Method, amountMinor: number, day: string): string => {
      const id = Id.next();
      payments.push({
        id,
        orgId: k.orgId,
        folioId,
        method,
        amountMinor,
        state: "captured",
        receivedAt: `${day}T${day === today ? "07" : "15"}:40:00.000Z`,
      });
      return id;
    };
    let paidInFull: boolean;
    if (b.channel === "direct") {
      const tax = taxesOf(b);
      const total = nightsOf(b) + tax.vat + tax.city;
      line("tax", "VAT", tax.vat);
      line("tourist_tax", "City tax", tax.city);
      const paid = Math.round((total * DEPOSIT_PERCENT) / 100);
      pay("card", paid, b.bookedOn);
      const due = planOf(b, total, paid)[0]?.dueOn ?? b.bookedOn;
      const rest = due <= today ? pay("card", total - paid, due) : null;
      paidInFull = rest !== null;
      if (b.arrival >= dayFrom(k, -30)) plans.push({ stay: b, total, paid, rest });
    } else {
      const total = nightsOf(b);
      const here = b.channel === "BookingCom" ? b.arrival < today : b.arrival <= today;
      const nth = Number(b.guest) % 10;
      const method: Method =
        b.channel === "Expedia"
          ? "virtual_card"
          : nth < 7
            ? "card"
            : nth < 9
              ? "cash"
              : "bank_transfer";
      const part = open.has(b.id);
      const amount = part ? Math.round(total / 200) * 100 : total;
      const never = part && [...open][0] === b.id;
      if (here && !never) pay(method, amount, b.arrival);
      paidInFull = here && !part;
    }
    const over = paidInFull && b.departure < today;
    folios.push({
      id: folioId,
      orgId: k.orgId,
      propertyId: b.propertyId,
      bookingId: b.id,
      currency: "EUR",
      state: over ? "closed" : "open",
      createdAt: `${b.bookedOn}T09:00:00.000Z`,
      closedAt: over ? `${b.departure}T12:00:00.000Z` : null,
    });
  }

  await asSystem(k.db, k.orgId, async (tx) => {
    for (const part of chunks(folios)) await tx.insert(schema.folio).values(part);
    for (const part of chunks(lines)) await tx.insert(schema.folioLine).values(part);
    for (const part of chunks(payments)) await tx.insert(schema.payment).values(part);
    const repo = new DrizzlePaymentRuleRepository(tx, k.orgId);
    for (const { stay, total, paid, rest } of plans) {
      await repo.saveSchedule(stay.id, "EUR", planOf(stay, total, paid));
      if (rest === null) continue;
      const [first] = await repo.listSchedule(stay.id);
      if (first) await repo.settleInstalment(first.id, { state: "paid", paymentId: rest });
    }
  });
}

const chunks = <T>(rows: readonly T[], size = 400): T[][] =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) =>
    rows.slice(i * size, (i + 1) * size),
  );

/** Links a host sent: everything that is open, one thing that broke, and one paid already. */
export async function seedPaymentLinks(k: Kit): Promise<string | null> {
  const soon = staysOf(
    k,
    (b) => b.channel === "BookingCom" && b.arrival > dayFrom(k, 2) && b.arrival < dayFrom(k, 30),
  );
  const [waiting, settled] = soon;
  const gone = staysOf(k, (b) => b.channel === "BookingCom" && b.departure <= dayFrom(k, 0)).sort(
    (a, b) => b.departure.localeCompare(a.departure),
  )[0];
  const paid = await asSystem(k.db, k.orgId, async (tx) => {
    if (gone) {
      const id = await askForPayment(k, tx, k.orgId, {
        bookingId: gone.id,
        kind: "part",
        amountMinor: 4500,
        label: "Broken bedside lamp",
        addToBill: true,
        userId: k.owner.id,
      });
      await sendPaymentLink(k, tx, k.orgId, id, {
        what: "ask",
        note: "It happens, please do not worry about it.",
        userId: k.owner.id,
      });
    }
    if (!settled) return null;
    const id = await askForPayment(k, tx, k.orgId, {
      bookingId: settled.id,
      kind: "balance",
      userId: k.owner.id,
    });
    await sendPaymentLink(k, tx, k.orgId, id, { what: "ask", userId: k.owner.id });
    return id;
  });
  if (paid)
    await payRequest(
      k,
      k.orgId,
      { requestId: paid, paymentMethodToken: "tok_visa", returnUrl: k.appUrl },
      systemRunner(k.db, k.orgId),
    );
  if (!waiting) return null;
  return asSystem(k.db, k.orgId, async (tx) => {
    const id = await askForPayment(k, tx, k.orgId, {
      bookingId: waiting.id,
      kind: "balance",
      userId: k.owner.id,
    });
    await sendPaymentLink(k, tx, k.orgId, id, { what: "ask", userId: k.owner.id });
    await linkOpened(k, tx, k.orgId, id);
    return paymentUrl(k, tx, k.orgId, id);
  });
}

/** Four quotes: one the guest has open, one not sent yet, one that became a booking, one too late. */
export async function seedQuotes(k: Kit): Promise<string | null> {
  const make = async (
    tx: Tx,
    kit: Kit,
    q: {
      listing: string;
      from: number;
      nights: number;
      adults: number;
      children?: number;
      guest: { name: string; surname: string; email: string };
      language: string;
      words: string | null;
      /** Off the price of the booking site, in percent. */
      off: number;
      validDays: number;
      keepFree: boolean;
    },
  ): Promise<string | null> => {
    const l = listingOf(k, q.listing);
    const rt = l.roomTypes[0]!;
    const free = await freeNights(tx, rt.id, dayFrom(k, q.from), q.nights);
    if (!free) return null;
    const terms = {
      ratePlanId: rt.ratePlanId,
      arrivalDate: free.from,
      departureDate: free.to,
      adults: q.adults,
      children: q.children ?? 0,
      ...(q.children ? { childAges: Array.from({ length: q.children }, (_, i) => 6 + i * 3) } : {}),
      extras: [],
      payNow: "listing" as const,
      validDays: q.validDays,
    };
    const { listMinor } = await draftQuote(kit, tx, k.orgId, { ...terms, nightsMinor: null });
    const nightsMinor =
      listMinor === null ? null : Math.round((listMinor * (100 - q.off)) / 10_000) * 100;
    return saveQuote(
      kit,
      tx,
      k.orgId,
      {
        ...terms,
        nightsMinor,
        guest: { ...q.guest, phone: null },
        language: q.language,
        words: q.words,
        keepFree: q.keepFree,
        remind: true,
      },
      { userId: k.owner.id },
    );
  };
  return asSystem(k.db, k.orgId, async (tx) => {
    // made a week ago, good for three days, never answered
    const then: Kit = {
      ...k,
      clock: new FakeClock(new Date(Date.parse(k.nowIso) - 7 * 86_400_000).toISOString()),
    };
    const ended = await make(tx, then, {
      listing: "sintra",
      from: 52,
      nights: 3,
      adults: 2,
      guest: { name: "Nils", surname: "Aaberg", email: "nils.aaberg@example.com" },
      language: "en",
      words: null,
      off: 5,
      validDays: 3,
      keepFree: false,
    });
    if (ended) await sendQuote(then, tx, k.orgId, ended);
    const booked = await make(tx, k, {
      listing: "alfama",
      from: 70,
      nights: 5,
      adults: 2,
      guest: { name: "Inès", surname: "Morvan", email: "ines.morvan@example.com" },
      language: "fr",
      words: "Comme promis au téléphone, voici le prix pour vos cinq nuits.",
      off: 10,
      validDays: 5,
      keepFree: true,
    });
    if (booked) {
      await sendQuote(k, tx, k.orgId, booked);
      await offerOpened(k, tx, k.orgId, booked);
      await bookQuote(k, tx, k.orgId, booked, { mail: false, by: k.owner.id });
    }
    await make(tx, k, {
      listing: "cascais",
      from: 90,
      nights: 7,
      adults: 6,
      children: 2,
      guest: { name: "Robert", surname: "Ashdown", email: "robert.ashdown@example.com" },
      language: "en",
      words: "Two families, one week: this is the best price I can make for the house.",
      off: 12,
      validDays: 7,
      keepFree: false,
    });
    const open = await make(tx, k, {
      listing: "chiado",
      from: 40,
      nights: 4,
      adults: 2,
      guest: { name: "Claire", surname: "Fontaine", email: "claire.fontaine@example.com" },
      language: "fr",
      words: "Bonjour Claire, voici les dates dont nous avons parlé. Je les garde pour vous.",
      off: 8,
      validDays: 5,
      keepFree: true,
    });
    if (!open) return null;
    await sendQuote(k, tx, k.orgId, open);
    await offerOpened(k, tx, k.orgId, open);
    return quoteUrl(k, tx, k.orgId, open);
  });
}

/** The nights of a whole home and of its parts, counted again now that they belong together. */
export async function recount(k: Kit, tx: Tx, listings: readonly Listing[]): Promise<void> {
  for (const l of listings)
    for (const rt of l.roomTypes)
      await recomputeAvailability(
        tx,
        k.orgId,
        l.id,
        rt.id,
        k.today.toString(),
        dayFrom(k, 364),
        Date.parse(k.nowIso),
        "combined_listing",
      );
}
