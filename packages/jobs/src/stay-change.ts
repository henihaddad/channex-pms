import {
  LocalDate,
  priceStay,
  priceStayChange,
  type Clock,
  type Crypto,
  type FollowPlanInput,
  type PaymentProvider,
  type StayChangeInput,
  type StayDiscount,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  whomToAsk,
  type Tx,
} from "@pms/db";
import { placePrices } from "./booking-engine.js";
import { planBasis } from "./booking-money.js";
import { guestContact } from "./guest-contact.js";
import { askingAt, whyQuiet } from "./asking.js";

interface DatesChange {
  bookingId: string;
  /** The nights as they were sold, and what the calendar asks for the new ones. */
  nightly: Readonly<Record<string, number>>;
  rates: ReadonlyMap<string, number>;
  from: string;
  to: string;
}

/** What the price of other dates is worked out from: the booking's own terms, today's rates. */
async function priceBasis(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  change: DatesChange,
) {
  const repo = new DrizzleTermsRepository(tx, orgId);
  const stay = (await repo.stay(change.bookingId))!;
  const terms = await repo.get(change.bookingId);
  const sheet = await placePrices(deps, tx, orgId, stay.propertyId);
  const hand = await new DrizzleBillingRepository(tx, orgId).byHand(change.bookingId);
  const price: StayChangeInput = {
    currency: stay.currency,
    before: change.nightly,
    from: change.from,
    to: change.to,
    rates: change.rates,
    today: sheet.bookedOn,
    discounts: sheet.pricing.discounts,
    terms,
    party: { adults: stay.adults, children: stay.children },
    otherMinor: hand.chargedMinor - hand.reducedMinor,
  };
  return { stay, terms, sheet, price };
}

/**
 * What other dates add to everything the guest pays: the nights at today's price less the
 * discount the new length earns, and the fees and taxes that come with them.
 */
export async function datesDifference(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
  change: DatesChange,
): Promise<number> {
  const { before, after } = priceStayChange((await priceBasis(deps, tx, orgId, change)).price);
  return after.totalMinor - before.totalMinor;
}

/**
 * Other dates for a stay sold here (spec 08 §8.4, RES-8): everything its new price and its
 * payments are worked out from, so the host sees both before saving and can agree another total
 * with the guest on the spot. The figures themselves are core's: `priceStayChange`,
 * `agreeStayChange` and `followPlan`.
 */
export interface StayChangeBasis {
  price: StayChangeInput;
  /** `totalMinor` is what the booking costs now; the plan of the new dates takes their total. */
  payment: FollowPlanInput;
  /** The same stay as a new booking made today, with the discount it earns as a whole. */
  freshMinor: number | null;
  /** How the guest is asked for what falls due: their card, a mail with a link, or not by us. */
  asks: "card" | "mail" | null;
  /** The guest has an address, so they can be mailed the new dates. */
  canTell: boolean;
}

export async function stayChangeBasis(
  deps: { crypto: Crypto; clock: Clock; payments: PaymentProvider },
  tx: Tx,
  orgId: string,
  change: DatesChange,
): Promise<StayChangeBasis> {
  const { stay, terms, sheet, price } = await priceBasis(deps, tx, orgId, change);
  const first = LocalDate.parse(change.from);
  const nights = first.daysUntil(LocalDate.parse(change.to));
  const rates = Array.from({ length: nights }, (_, n) =>
    change.rates.get(first.plusDays(n).toString()),
  );
  const fresh = rates.every((r) => r !== undefined)
    ? priceStay({
        currency: stay.currency,
        roomMinor: rates.reduce((a, r) => a + r, 0),
        nights,
        party: { ...price.party, pets: terms?.pets ?? 0 },
        fees: sheet.pricing.fees,
        waived: terms?.waived ?? [],
        extras: terms?.extras ?? [],
        taxes: sheet.taxes,
        arrivalDate: change.from,
        bookedOn: sheet.bookedOn,
        discounts: sheet.pricing.discounts,
      }).totalMinor + price.otherMinor
    : null;
  const payment = await planBasis(deps, tx, orgId, stay, terms);
  const asking = await askingAt(deps, tx, orgId);
  const card =
    asking.by === "link" &&
    (await new DrizzlePaymentScheduleRepository(tx, orgId).savedCard(change.bookingId)) !== null;
  const canTell = Boolean((await guestContact(deps, tx, orgId, change.bookingId))?.email);
  const whom = await whomToAsk(tx, { bookingId: change.bookingId });
  return {
    price,
    payment: { ...payment, arrival: change.from },
    freshMinor: fresh,
    asks: card ? "card" : whom && whyQuiet(whom, asking) === null ? "mail" : null,
    canTell,
  };
}

/** What is off the nights now, for the bill; the terms a booking was sold on stay as they are. */
export async function rememberDiscount(
  tx: Tx,
  orgId: string,
  bookingId: string,
  discount: StayDiscount | null,
): Promise<StayDiscount | null> {
  const repo = new DrizzleTermsRepository(tx, orgId);
  const terms = await repo.get(bookingId, true);
  if (terms) await repo.save(bookingId, { ...terms, discount });
  return terms?.discount ?? null;
}
