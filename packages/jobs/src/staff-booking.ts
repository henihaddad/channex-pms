import {
  checkSellable,
  CITY_TAX,
  DateRange,
  directBookingRevision,
  followPlan,
  Id,
  nightsForTotal,
  priceStay,
  rulesOf,
  spreadTotal,
  stayCharges,
  toldWhenBooking,
  type ChargedFee,
  type Clock,
  type Crypto,
  type DepositTerms,
  type Instalment,
  type PricedStay,
  type StayTerms,
} from "@pms/core";
import {
  DrizzleAriStore,
  DrizzleBillingRepository,
  DrizzleDepositRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  DrizzleRoomsRepository,
  DrizzleTermsRepository,
  guestToTypeIn,
  rawRows,
  sql,
  type Tx,
} from "@pms/db";
import { freeNights } from "./availability.js";
import {
  applyDirectRevision,
  applyDiscount,
  cancellationPolicy,
  placePrices,
} from "./booking-engine.js";
import { followPayments, writeCharges } from "./booking-money.js";
import { askConfirmation } from "./guest-mail.js";

/**
 * A booking the host takes themselves, on the phone or at the desk (spec 08 §8.11). It costs
 * what the website would have asked for the same stay, fees, discounts and taxes included,
 * unless the host agrees another figure or leaves a fee off; and its payments follow the same
 * plan. The form shows this price before saving, and the save works it out again.
 */
export interface StaffStay {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  /** First night and check-out day: a half-open stay (rule 5). */
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  pets: number;
  /** Fees by id, and `CITY_TAX`, that this guest does not pay. */
  waived: readonly string[];
  /** Everything the guest pays, agreed by hand, fees and taxes inside; null asks the price list. */
  totalMinor: number | null;
}

export interface StaffPrice {
  currency: string;
  nights: number;
  /** Why the stay cannot be booked: a night that is taken, or one without a price. */
  blocked: string[];
  /**
   * The property's own rules this stay breaks. They bind guests, not the host, and nobody who has
   * booked already on a linked site.
   */
  broken: string[];
  /**
   * The linked calendar that has a guest on exactly these nights (spec 06 §6.7a): the booking is
   * taken to be that guest's, so the nights they closed are no obstacle to it.
   */
  typesIn: { linkId: string; site: string } | null;
  /** The longest minimum stay that applies on arrival, when one does. */
  minStay: number | null;
  /** More guests than the room sleeps. */
  crowded: { guests: number; sleeps: number } | null;
  /** The stay priced; null when it cannot be. */
  priced: PricedStay | null;
  /** Each night as it is sold, any discount already off. */
  nightly: Record<string, number>;
  /** Each night before the discount: the calendar's price, or its share of an agreed figure. */
  calendar: Record<string, number>;
  /** What the price list asks for this stay, when the host agreed another figure. */
  listMinor: number | null;
  /** The least a typed total can be: the fees and taxes left on, with nights for free. */
  leastMinor: number;
  /** The fees and the city tax of this stay, the ones left off included. */
  charges: Array<{ id: string; fee: ChargedFee | null; amountMinor: number; waived: boolean }>;
  terms: Omit<StayTerms, "askGuest">;
  /** What the guest is asked for, and when. */
  plan: Instalment[];
  /** The damage deposit they are asked for as well, never part of the price. */
  deposit: DepositTerms | null;
  /** The property's own day: what is due by it is due now. */
  bookedOn: string;
}

type Deps = { crypto: Crypto; clock: Clock };
const BLOCKS = /^(no availability|no rate|departure must)/;

export async function priceStaffStay(
  deps: Deps,
  tx: Tx,
  orgId: string,
  stay: StaffStay,
  receivedMinor: "all" | "nothing" = "nothing",
): Promise<StaffPrice> {
  const cells = await new DrizzlePropertyRepository(tx, orgId).rateCells(
    stay.ratePlanId,
    stay.arrivalDate,
    stay.departureDate,
  );
  const left = (
    await new DrizzleAriStore(tx).roomsLeft(stay.propertyId, stay.arrivalDate, stay.departureDate)
  ).filter((n) => n.roomTypeId === stay.roomTypeId);
  const full = left.some((n) => n.date < stay.departureDate && n.available < 1);
  const typesIn = full
    ? await guestToTypeIn(tx, {
        roomTypeId: stay.roomTypeId,
        from: stay.arrivalDate,
        to: stay.departureDate,
      })
    : null;
  const check = checkSellable({
    arrivalDate: stay.arrivalDate,
    departureDate: stay.departureDate,
    rateCells: cells,
    availability: typesIn
      ? await freeNights(
          tx,
          stay.roomTypeId,
          stay.arrivalDate,
          stay.departureDate,
          deps.clock.now().toString(),
          { linkId: typesIn.linkId },
        )
      : new Map(left.map((n) => [n.date, n.available])),
    kept: new Map(left.flatMap((n) => (n.why && n.kept >= n.available ? [[n.date, n.why]] : []))),
  });
  const [place] = await rawRows<{ currency: string; sleeps: number | null }>(
    tx,
    sql`select p.currency, (select rt.max_occupancy from room_type rt where rt.id = ${stay.roomTypeId} and rt.property_id = p.id) as sleeps
        from property p where p.id = ${stay.propertyId}`,
  );
  const currency = place?.currency ?? "EUR";
  const sheet = await placePrices(deps, tx, orgId, stay.propertyId);
  const rules = rulesOf(sheet.plan);
  const dates = nightsOf(stay.arrivalDate, stay.departureDate);
  const nights = dates.length;
  const first = cells.find((c) => c.date === stay.arrivalDate)?.values;
  const longest = Math.max(first?.minStayArrival ?? 0, first?.minStay ?? 0);
  const guests = stay.adults + stay.children;
  const base = {
    currency,
    nights,
    party: { adults: stay.adults, children: stay.children, pets: stay.pets },
    fees: sheet.pricing.fees,
    extras: [],
    taxes: sheet.taxes,
  };
  const onTheList = {
    ...base,
    roomMinor: check.totalMinor,
    arrivalDate: stay.arrivalDate,
    bookedOn: sheet.bookedOn,
    discounts: sheet.pricing.discounts,
  };
  // an agreed figure needs no price on the calendar; the price list does
  const reasons = check.reasons.filter((r) => stay.totalMinor === null || !r.startsWith("no rate"));
  const nightsMinor =
    stay.totalMinor === null
      ? null
      : nightsForTotal({ ...base, waived: stay.waived }, stay.totalMinor);
  const blocked = reasons.filter((r) => BLOCKS.test(r));
  const priced =
    nights < 1 || blocked.length > 0 || (stay.totalMinor !== null && nightsMinor === null)
      ? null
      : nightsMinor === null
        ? priceStay({ ...onTheList, waived: stay.waived })
        : priceStay({
            ...onTheList,
            waived: stay.waived,
            roomMinor: nightsMinor,
            discounts: null,
          });
  const everyNight = check.reasons.some((r) => r.startsWith("no rate"))
    ? Object.fromEntries(dates.map((d) => [d, 1]))
    : check.nightly;
  const all = stayCharges({ ...base, nightsMinor: 0 });
  const calendar = !priced
    ? {}
    : nightsMinor === null
      ? check.nightly
      : spreadTotal(everyNight, nightsMinor);
  return {
    currency,
    nights,
    blocked,
    broken: typesIn ? [] : reasons.filter((r) => !BLOCKS.test(r)),
    typesIn,
    minStay: longest > 1 ? longest : null,
    crowded: place?.sleeps && guests > place.sleeps ? { guests, sleeps: place.sleeps } : null,
    priced,
    nightly: applyDiscount(calendar, priced?.discount?.amountMinor ?? 0),
    calendar,
    listMinor:
      stay.totalMinor === null || check.reasons.some((r) => BLOCKS.test(r))
        ? null
        : priceStay({ ...onTheList, waived: stay.waived }).totalMinor,
    leastMinor: stayCharges({ ...base, waived: stay.waived, nightsMinor: 0 }).chargesMinor,
    charges: [
      ...all.fees.map((fee) => ({
        id: fee.id,
        fee,
        amountMinor: fee.amountMinor,
        waived: stay.waived.includes(fee.id),
      })),
      ...(all.cityTaxMinor > 0
        ? [
            {
              id: CITY_TAX,
              fee: null,
              amountMinor: all.cityTaxMinor,
              waived: stay.waived.includes(CITY_TAX),
            },
          ]
        : []),
    ],
    bookedOn: sheet.bookedOn,
    terms: {
      pets: stay.pets,
      fees: sheet.pricing.fees,
      waived: [...stay.waived],
      extras: [],
      taxes: sheet.taxes,
      discount: priced?.discount ?? null,
      rules,
      cancellation: await cancellationPolicy(tx, stay.propertyId),
    },
    plan: priced
      ? followPlan({
          rules,
          totalMinor: priced.totalMinor,
          currency,
          arrival: stay.arrivalDate,
          bookedOn: sheet.bookedOn,
          today: sheet.bookedOn,
          receivedMinor: receivedMinor === "all" ? priced.totalMinor : 0,
          requestedMinor: 0,
          open: [],
          planned: false,
        })
      : [],
    deposit: sheet.plan?.currency === currency ? sheet.plan.deposit : null,
  };
}

export interface StaffBooking extends StaffStay {
  guest: { name: string; surname: string };
  email?: string | undefined;
  phone?: string | undefined;
  language?: string | undefined;
  /** When they come, "HH:MM", and what they ask for, a wish per line (BK-12). */
  expectedAt?: string | undefined;
  askedFor?: string | undefined;
  /** Money already received, all of it, written on the folio as a payment. */
  payment: "later" | "card" | "cash" | "bank_transfer";
  /** The host saw which of their own rules this stay breaks, and books it all the same. */
  allowBroken: boolean;
  /** Mail the guest a link when an amount is due (PAY-7). */
  askGuest: boolean;
  /** Mail the guest their confirmation and the link to their page now. */
  confirm: boolean;
  source: "staff" | "phone" | "walk_in" | "direct";
  createdBy: string;
}

export type StaffBooked =
  | { ok: true; bookingId: string; price: StaffPrice }
  | { ok: false; price: StaffPrice; error: string };

export async function bookStaffStay(
  deps: Deps,
  tx: Tx,
  orgId: string,
  b: StaffBooking,
): Promise<StaffBooked> {
  // a guest may be taking the same room on the website this very moment
  await new DrizzleRoomsRepository(tx).lockProperty(b.propertyId);
  const price = await priceStaffStay(deps, tx, orgId, b);
  const { priced } = price;
  if (!priced)
    return {
      ok: false,
      price,
      error:
        price.blocked.join("; ") ||
        `the fees and taxes alone come to more than ${String(b.totalMinor)}`,
    };
  if (price.broken.length > 0 && !b.allowBroken)
    return { ok: false, price, error: price.broken.join("; ") };
  const nowIso = deps.clock.now().toString();
  const rev = directBookingRevision(
    {
      bookingId: Id.next(),
      propertyId: b.propertyId,
      roomTypeId: b.roomTypeId,
      ratePlanId: b.ratePlanId,
      arrivalDate: b.arrivalDate,
      departureDate: b.departureDate,
      currency: price.currency,
      occupancy: { adults: b.adults, children: b.children, infants: 0 },
      customer: {
        ...b.guest,
        ...(b.email ? { email: b.email } : {}),
        ...(b.phone ? { phone: b.phone } : {}),
        ...(b.language ? { language: b.language } : {}),
      },
      told: toldWhenBooking({ arrival_hour: b.expectedAt, notes: b.askedFor }),
      source: b.source,
      nowIso,
    },
    {
      ok: true,
      reasons: [],
      nightly: price.nightly,
      totalMinor: Object.values(price.nightly).reduce((a, n) => a + n, 0),
    },
  );
  if (!rev.ok) return { ok: false, price, error: rev.error.message };
  const bookingId = await applyDirectRevision(deps, tx, orgId, rev.value, "direct_booking");
  await new DrizzleTermsRepository(tx, orgId).save(bookingId, {
    ...price.terms,
    askGuest: b.askGuest,
  });
  await writeCharges(tx, orgId, bookingId);
  if (b.payment !== "later" && priced.totalMinor > 0) {
    const billing = new DrizzleBillingRepository(tx, orgId);
    await billing.addPayment(
      await billing.ensureFolio(bookingId),
      { method: b.payment, amountMinor: priced.totalMinor, state: "captured" },
      b.createdBy,
    );
  }
  await followPayments(deps, tx, orgId, bookingId);
  if (price.deposit)
    await new DrizzleDepositRepository(tx, orgId).ask({
      ...price.deposit,
      bookingId,
      currency: price.currency,
      createdBy: null,
      createdAt: nowIso,
    });
  // a guest with an address can be written to from the inbox, like any other
  if (b.email)
    await new DrizzleMessagingRepository(tx, orgId, deps.crypto).ensureThreadForBooking(bookingId);
  if (b.email && b.confirm) await askConfirmation(deps, tx, orgId, bookingId);
  return { ok: true, bookingId, price };
}

const nightsOf = (from: string, to: string): string[] =>
  from < to ? [...DateRange.parse(from, to).dates()].map(String) : [];
