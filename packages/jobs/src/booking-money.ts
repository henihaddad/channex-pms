import {
  channelKey,
  chargeLines,
  followLines,
  followPlan,
  noShowLines,
  owedMinor,
  rulesOf,
  soldHere,
  stayCharges,
  type BookedExtra,
  type Clock,
  type Extra,
  type FollowPlanInput,
  type PaymentPlan,
  type PaymentRule,
  type StayTerms,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleDepositRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzlePricingDefaultsRepository,
  DrizzleTermsRepository,
  type StayMoney,
  type Tx,
} from "@pms/db";
import type { Crypto } from "@pms/core";

/**
 * A booking's money, kept in step with the booking (spec 10 §10.2b and §10.4b). Whatever
 * changes what a stay costs, its dates, its party, an extra, a payment, a cancellation, ends
 * here: the folio carries what the stay owes by its own terms, and the instalments still open
 * ask for what is left of it, no more.
 */

/** The property's prices as they are today: what a booking made now is sold on. */
export async function todaysTerms(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<Pick<StayTerms, "fees" | "taxes" | "rules">> {
  const settings = await new DrizzleBookingEngineRepository(tx, orgId, deps.crypto).settings(
    propertyId,
  );
  const pricing = await new DrizzlePricingDefaultsRepository(tx).get(propertyId);
  return {
    fees: pricing.fees,
    taxes: settings.taxes,
    rules: rulesOf(await new DrizzlePaymentPlanRepository(tx, orgId).direct(propertyId)),
  };
}

/**
 * The payment plan that covers a stay today (spec 10 §10.4c): the one of the place the guest booked,
 * on the channel they booked it on, in the currency they pay in.
 */
export const planOfStay = (
  tx: Tx,
  orgId: string,
  stay: Pick<StayMoney, "soldAt" | "otaName" | "currency">,
): Promise<PaymentPlan | null> =>
  new DrizzlePaymentPlanRepository(tx, orgId).for({
    propertyId: stay.soldAt,
    channel: channelKey(stay.otaName),
    currency: stay.currency,
  });

/**
 * The payments a stay is held to: those agreed when it was booked. One without terms of its own was
 * made before they were written down, and follows the plan in force as it always has. A guest of a
 * channel nothing was agreed with, and nothing was ever planned for, pays at the place.
 */
export async function rulesOfStay(
  tx: Tx,
  orgId: string,
  stay: Pick<StayMoney, "bookingId" | "soldAt" | "otaName" | "currency">,
  terms: StayTerms | null,
): Promise<readonly PaymentRule[]> {
  if (terms) return terms.rules;
  const planned = async () =>
    (await new DrizzlePaymentScheduleRepository(tx, orgId).list(stay.bookingId)).some(
      (p) => p.kind === "rule",
    );
  return soldHere(stay.otaName) || (await planned())
    ? rulesOf(await planOfStay(tx, orgId, stay))
    : [];
}

/** Terms that hold a booking to nothing yet: the price of a channel's booking is the channel's. */
export const NOTHING_AGREED: StayTerms = {
  pets: 0,
  fees: [],
  waived: [],
  extras: [],
  taxes: { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
  discount: null,
  rules: [],
  cancellation: null,
  askGuest: false,
};

/**
 * Put the stay's own charges on its folio and take off what no longer applies (BE-14): what its
 * terms say, for a booking that has any, and what a room nobody came to comes down to. A night
 * the daily close has posted keeps its line, and one beside it says what it is worth now: the
 * guest who agreed another price, or left early, does not find the old one on the bill.
 */
export async function writeCharges(tx: Tx, orgId: string, bookingId: string): Promise<void> {
  const repo = new DrizzleTermsRepository(tx, orgId);
  const stay = await repo.stay(bookingId);
  if (!stay) return;
  const terms = await repo.get(bookingId);
  const cancelled = stay.status === "cancelled";
  // a channel's booking, or one made before terms were kept, says nothing about its own charges;
  // and nobody sleeps, cleans up after or pays a city tax for a stay cancelled or not used
  const own =
    !terms || cancelled || stay.absent
      ? []
      : chargeLines(
          stayCharges({
            currency: stay.currency,
            nightsMinor: stay.nightsMinor,
            nights: stay.nights,
            party: { adults: stay.adults, children: stay.children, pets: terms.pets },
            fees: terms.fees,
            waived: terms.waived,
            extras: terms.extras,
            taxes: terms.taxes,
          }),
          terms.extras,
        );
  const wanted = [...own, ...noShowLines(await repo.absentRooms(stay), cancelled)];
  const billing = new DrizzleBillingRepository(tx, orgId);
  for (const n of await billing.nightsOff(bookingId))
    await billing.addLine(await billing.ensureFolio(bookingId), {
      kind: "room",
      description: `${n.description}, new price`,
      date: n.date,
      amountMinor: n.minor,
      postingKey: `room:${n.bookingRoomId}:${n.date}:${String(n.lines)}`,
    });
  const changes = followLines(wanted, await billing.stayCharges(bookingId), stay.arrivalDate);
  if (changes.add.length + changes.update.length + changes.remove.length > 0)
    await billing.writeStayCharges(bookingId, changes, stay.arrivalDate);
}

const spoken = (minor: number[]): number => minor.reduce((a, b) => a + b, 0);

/** What a stay costs altogether, whoever has paid what. */
export const stayCost = (stay: StayMoney): number =>
  owedMinor({
    status: stay.status,
    paymentCollect: stay.paymentCollect,
    totalMinor: stay.nightsMinor,
    roomChargesMinor: stay.roomChargesMinor,
    otherChargesMinor: stay.otherChargesMinor,
  });

/**
 * What a live booking's instalments are worked out from (`followPlan`): the payments it was sold
 * with (`rulesOfStay`). A quote for other dates asks the same of another total and another arrival. Damage is in no plan:
 * it is taken from the deposit, or settled between the host and the guest, never off a card by itself.
 */
export async function planBasis(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  stay: StayMoney,
  terms: StayTerms | null,
): Promise<FollowPlanInput> {
  const rows = await new DrizzlePaymentScheduleRepository(tx, orgId).list(stay.bookingId);
  const open = rows.filter((p) => p.state === "scheduled");
  return {
    rules: await rulesOfStay(tx, orgId, stay, terms),
    totalMinor: stayCost(stay) - stay.damageMinor,
    currency: stay.currency,
    arrival: stay.arrivalDate,
    bookedOn: stay.bookedOn,
    paymentCollect: stay.paymentCollect,
    today: deps.clock.today(stay.timezone).toString(),
    receivedMinor: stay.receivedMinor - stay.fromDepositMinor,
    requestedMinor: spoken(open.filter((p) => p.kind === "request").map((p) => p.amountMinor)),
    open: open.filter((p) => p.kind === "rule").map((p) => ({ ruleId: p.ruleId, dueOn: p.dueOn })),
    planned: rows.some((p) => p.kind === "rule"),
  };
}

/**
 * Make the open instalments ask for what the plan expects on what the stay costs now, less
 * what was received or asked for by hand (PAY-6). A deposit is waited for as long as somebody comes.
 */
export async function followPayments(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  const terms = new DrizzleTermsRepository(tx, orgId);
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const stay = await terms.stay(bookingId);
  if (!stay) return;
  await new DrizzleDepositRepository(tx, orgId).follow(
    bookingId,
    stay.status !== "cancelled" && !stay.absent,
    deps.clock.now().toString(),
  );
  if (stay.status === "cancelled") {
    await schedule.cancelOpen(bookingId);
    return;
  }
  const basis = await planBasis(deps, tx, orgId, stay, await terms.get(bookingId));
  await schedule.follow(bookingId, stay.currency, followPlan(basis));
}

/**
 * Money that came in outside the processor, once it is written down (PAY-6). Exactly the amount
 * somebody here asked for settles that; otherwise it is for what was to come first, by its day. A
 * request it covers is paid, one it covers in part asks for the rest, and the plan follows.
 */
export async function moneyByHand(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  m: { bookingId: string; paymentId: string; amountMinor: number },
): Promise<void> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const open = (await schedule.list(m.bookingId)).filter((p) => p.state === "scheduled");
  const meant = open.find((p) => p.kind === "request" && p.amountMinor === m.amountMinor);
  let left = m.amountMinor;
  for (const p of meant ? [meant] : open) {
    const part = Math.min(left, p.amountMinor);
    left -= part;
    if (p.kind !== "request" || part <= 0) continue;
    if (part === p.amountMinor) await schedule.paid(p.id, m.paymentId, part);
    else await schedule.lower(p.id, p.amountMinor - part);
  }
  await followPayments(deps, tx, orgId, m.bookingId);
}

/** Both, after anything that changes what a booking costs. */
export async function followMoney(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  await writeCharges(tx, orgId, bookingId);
  await followPayments(deps, tx, orgId, bookingId);
}

/**
 * Put an extra on a booking that is already made (spec 10 §10.6): priced for the party and the
 * nights, and priced again when they change. A booking without terms of its own, a channel's,
 * gets terms that hold nothing but its extras.
 */
export async function addExtra(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  extra: Extra,
  key: string,
  quantity = 1,
): Promise<void> {
  const repo = new DrizzleTermsRepository(tx, orgId);
  const own = await repo.get(bookingId, true);
  const stay = own ? null : await repo.stay(bookingId);
  const terms: StayTerms = own ?? {
    ...NOTHING_AGREED,
    rules: stay ? [...(await rulesOfStay(tx, orgId, stay, null))] : [],
    askGuest: soldHere(stay?.otaName),
  };
  // the same press twice is one extra
  if (terms.extras.some((e) => e.key === key)) return;
  await repo.save(bookingId, { ...terms, extras: [...terms.extras, { key, extra, quantity }] });
  await followMoney(deps, tx, orgId, bookingId);
}

/** The extras a guest picked, as entries of the booking's own. */
export const bookedExtras = (
  chosen: ReadonlyArray<{ extra: Extra; quantity: number }>,
): BookedExtra[] => chosen.map(({ extra, quantity }) => ({ key: extra.id, extra, quantity }));
