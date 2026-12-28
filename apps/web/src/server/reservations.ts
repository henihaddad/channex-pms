import {
  checkSellable,
  directBookingChange,
  directBookingRevision,
  Id,
  LocalDate,
  ownBooking,
  paymentDays,
  quotePayment,
  spreadTotal,
  stayChoices,
  toldWhenBooking,
  turnedAway,
  type BookingRevisionPayload,
  type StayChoices,
  type StayEnding,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleBookingRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  lockInventory,
  rawRows,
  type ReservationDetail,
  sql,
} from "@pms/db";
import {
  agreeWithPlan,
  applyDirectRevision,
  askToPay,
  cancellationToday,
  directTerms,
  finishCancellation,
  freeNights,
  staffMoneyView,
  writeCancellation,
  type MoneyActor,
} from "@pms/jobs";
import { engineDeps } from "./booking-engine";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { guestsOf } from "./guests";
import { outside, type Outside } from "./outside";

/** The sellability check and price the staff form shows before saving; the same check the create runs. */
export async function staffCheck(
  ctx: ActorCtx,
  i: {
    propertyId: string;
    roomTypeId: string;
    ratePlanId: string;
    arrivalDate: string;
    departureDate: string;
  },
) {
  const rateCells = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).rateCells(
    i.ratePlanId,
    i.arrivalDate,
    i.departureDate,
  );
  const check = checkSellable({
    arrivalDate: i.arrivalDate,
    departureDate: i.departureDate,
    rateCells,
    availability: await freeNights(
      ctx.tx,
      i.roomTypeId,
      i.arrivalDate,
      i.departureDate,
      (await container()).clock.now().toString(),
    ),
  });
  const [prop] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from property where id = ${i.propertyId}`,
  );
  const first = rateCells.find((c) => c.date === i.arrivalDate)?.values;
  const longest = Math.max(first?.minStayArrival ?? 0, first?.minStay ?? 0);
  const minStay = longest > 1 ? longest : null;
  return { check, currency: prop?.currency ?? "EUR", minStay };
}

/** One apply path for staff, phone, walk-in and direct bookings (spec 08 §8.11); the engine uses the same function. */
export async function applyDirect(ctx: ActorCtx, rev: BookingRevisionPayload): Promise<string> {
  const c = await container();
  return applyDirectRevision(c, ctx.tx, ctx.orgId, rev, "direct_booking");
}

/** Who moves the money: a colleague, or the key of an app that acts for them. */
export const moneyActor = (ctx: Pick<ActorCtx, "actor" | "userId">): MoneyActor => ({
  type: ctx.actor.type === "service_account" ? "service_account" : "user",
  id: ctx.userId,
});

/** What the payment plan that covers a stay asks for, day by day (spec 10 §10.4c). */
export interface StaffPlan {
  name: string;
  nowMinor: number;
  later: Array<{ on: string; amountMinor: number }>;
  arrivalMinor: number;
  depositMinor: number | null;
  /** Guests pay by card on their own page; otherwise they read how to pay there. */
  online: boolean;
  /** Later payments are asked for by themselves on their day. */
  reminders: boolean;
}

/** The plan a phone or walk-in booking would follow, or null when none covers it. */
export async function staffPlan(
  ctx: ActorCtx,
  i: { propertyId: string; arrivalDate: string; totalMinor: number; currency: string },
): Promise<StaffPlan | null> {
  const deps = await engineDeps();
  const terms = await directTerms(
    deps,
    ctx.tx,
    ctx.orgId,
    i.propertyId,
    deps.clock.now().toString(),
  );
  if (!terms.plan) return null;
  const quoted = quotePayment({
    ...terms,
    plan: terms.plan,
    guarantee: { kind: "pay_at_property" },
    totalMinor: i.totalMinor,
    currency: i.currency,
    arrival: i.arrivalDate,
  });
  return {
    name: terms.plan.name,
    ...paymentDays({ totalMinor: i.totalMinor, ...quoted }, terms),
    depositMinor: quoted.deposit?.amountMinor ?? null,
    online: terms.canCharge,
    reminders: await new DrizzlePaymentPlanRepository(ctx.tx, ctx.orgId).reminders(),
  };
}

/** A new stay follows its payment plan; what falls due today is asked for right away. */
async function followPlan(ctx: ActorCtx, bookingId: string): Promise<void> {
  const deps = await engineDeps();
  const by = moneyActor(ctx);
  await agreeWithPlan(deps, ctx.tx, ctx.orgId, { bookingId, by });
  const money = await staffMoneyView(deps, ctx.tx, ctx.orgId, bookingId);
  if (money && money.owed.nowMinor > 0 && money.canAsk)
    await askToPay(deps, ctx.tx, ctx.orgId, { bookingId, by });
}

export interface StaffBookingInput {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  /** First night and check-out day: a half-open stay (rule 5). */
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  guest: { name: string; surname: string };
  /** The guest on file whom somebody picked: the stay is theirs, whatever else is typed. */
  guestId?: string | undefined;
  /** The guest who is not wanted back, once somebody has read why and books anyway (GST-5). */
  despite?: string | true | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  language?: string | undefined;
  /** A total typed over the rate plan's price, in minor units; null keeps the plan's price. */
  totalMinor: number | null;
  /**
   * How it is paid. `plan`: as the payment plan that covers the stay says, the guest is asked with
   * a link. `later`: somebody here collects. The others are money already received.
   */
  payment: "plan" | "later" | "card" | "cash" | "bank_transfer";
  /** What was received already, when it is not the whole price. */
  receivedMinor?: number | null;
  /** When they come, "HH:MM", and what they ask for, a wish per line. */
  expectedAt?: string | undefined;
  askedFor?: string | undefined;
  note?: string | undefined;
  source: "staff" | "phone" | "walk_in" | "direct";
}

/** Somebody the host does not want back: who, and what was written down about them. */
export interface Unwanted {
  person: string;
  why: string;
}

/**
 * Whether this is somebody whom the host does not want back: the one that was picked, or whoever has
 * this address or number. A name alone is no reason to stop a booking; the reservation says it then.
 */
async function unwantedGuest(ctx: ActorCtx, input: StaffBookingInput): Promise<Unwanted | null> {
  const guests = await guestsOf(ctx);
  const picked = input.guestId ? (await guests.standing(input.guestId))?.unwanted : null;
  if (picked && turnedAway(picked.by)) return { person: picked.person, why: picked.why };
  const found = await guests.notWanted({
    ...input.guest,
    email: input.email ?? null,
    phone: input.phone ?? null,
  });
  return found && turnedAway(found.by)
    ? { person: found.guest.person, why: found.guest.why }
    : null;
}

/**
 * A staff, phone, walk-in or API booking (spec 08 §8.11): checked against local availability
 * and restrictions, priced from the rate plan unless a total is given, applied through the
 * one direct-booking path, and pushed to the channels by the worker.
 */
export async function createStaffBooking(
  ctx: ActorCtx,
  input: StaffBookingInput,
): Promise<
  | { ok: true; bookingId: string }
  | { ok: false; error: string; reasons: string[]; unwanted?: Unwanted }
> {
  const c = await container();
  const unwanted = await unwantedGuest(ctx, input);
  if (unwanted && input.despite !== true && input.despite !== unwanted.person)
    return { ok: false, error: "The host does not want this guest back", reasons: [], unwanted };
  // the rooms are ours from the check until the booking is written: nobody else sells them meanwhile
  await lockInventory(ctx.tx, [input.roomTypeId]);
  const { check, currency } = await staffCheck(ctx, input);
  const priced =
    input.totalMinor !== null && check.ok
      ? {
          ...check,
          nightly: spreadTotal(check.nightly, input.totalMinor),
          totalMinor: input.totalMinor,
        }
      : check;
  const rev = directBookingRevision(
    {
      bookingId: Id.next(),
      propertyId: input.propertyId,
      roomTypeId: input.roomTypeId,
      ratePlanId: input.ratePlanId,
      arrivalDate: input.arrivalDate,
      departureDate: input.departureDate,
      currency,
      occupancy: { adults: input.adults, children: input.children, infants: 0 },
      customer: {
        ...input.guest,
        ...(input.email ? { email: input.email } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        ...(input.language ? { language: input.language } : {}),
      },
      told: toldWhenBooking({ arrival_hour: input.expectedAt, notes: input.askedFor }),
      source: input.source,
      nowIso: c.clock.now().toString(),
    },
    priced,
  );
  if (!rev.ok) return { ok: false, error: rev.error.message, reasons: check.reasons };
  const id = await applyDirect(ctx, rev.value);
  await theirs(ctx, id, input.guestId);
  if (input.payment === "plan") await followPlan(ctx, id);
  else if (input.payment !== "later") {
    const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
    await billing.addPayment(
      await billing.ensureFolio(id),
      {
        method: input.payment,
        amountMinor: input.receivedMinor ?? priced.totalMinor,
        state: "captured",
        receivedAt: c.clock.now().toString(),
      },
      ctx.userId,
    );
  }
  if (input.note?.trim())
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
      subjectType: "booking",
      subjectId: id,
      body: input.note.trim(),
      authorId: ctx.userId,
    });
  return { ok: true, bookingId: id };
}

/** The stay goes to the guest who was picked for it, unless they were erased meanwhile. */
async function theirs(
  ctx: ActorCtx,
  bookingId: string,
  guestId: string | undefined,
): Promise<void> {
  if (!guestId) return;
  const guests = await guestsOf(ctx);
  const known = await guests.standing(guestId);
  if (known && !known.erasedAt) await guests.bookedFor(bookingId, known.person);
}

export interface CancelledBooking {
  cancellationFeeMinor: number;
  /** On its way back to the guest's card. */
  refundedMinor: number;
  currency: string;
}

/** What can still be done to a stay on this day of the property's calendar (spec 08 §8.4). */
export const choicesOf = (d: ReservationDetail, today: string): StayChoices =>
  stayChoices({
    status: d.status,
    today,
    departureDate: d.departureDate,
    stayStates: d.rooms.map((r) => r.stayState),
  });

/**
 * A direct booking cancels here (spec 08 §8.4, 10 §10.6): with the policy's fee, or the one somebody
 * decided on. What the guest paid beyond it goes back to their card once this is committed. An OTA
 * booking is cancelled at the OTA.
 */
export async function cancelDirectBooking(
  ctx: ActorCtx,
  i: { bookingId: string; propertyId: string; feeMinor?: number | undefined },
): Promise<Outside<CancelledBooking>> {
  const { bookingId } = i;
  const deps = await engineDeps();
  const d = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, deps.crypto).detail(
    bookingId,
  );
  if (!d || d.propertyId !== i.propertyId)
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  if (!ownBooking(d.otaName))
    throw new HttpProblem(
      409,
      "ota_booking",
      "OTA bookings are modified at the OTA",
      `Cancel ${d.otaName ?? "this booking"} on the channel; the cancellation comes back here on its own`,
    );
  if (d.status === "cancelled")
    throw new HttpProblem(409, "already_cancelled", "This reservation is already cancelled");
  if (!choicesOf(d, LocalDate.at(deps.clock.now().toString(), d.timezone).toString()).cancel)
    throw new HttpProblem(
      409,
      "stay_over",
      "The last night of this stay is over",
      "Give money back, or mark a guest who never came as a no-show",
    );
  // the policy counts the nights, so it is asked before they are gone
  const terms = (await cancellationToday(deps, ctx.tx, ctx.orgId, bookingId))!;
  const feeMinor = i.feeMinor ?? terms.feeMinor;
  if (feeMinor > terms.mostMinor)
    throw new HttpProblem(422, "fee_too_high", "The fee cannot be more than the stay costs");
  const last = await new DrizzleBookingRepository(ctx.tx, ctx.orgId, deps.crypto).lastRevision(
    bookingId,
  );
  await applyDirect(
    ctx,
    directBookingChange(last!.revision, {
      status: "cancelled",
      nowIso: deps.clock.now().toString(),
      sequence: last!.count + 1,
    }),
  );
  const by = moneyActor(ctx);
  const written = await writeCancellation(deps, ctx.tx, ctx.orgId, { bookingId, feeMinor, by });
  return outside(async (run) => ({
    cancellationFeeMinor: feeMinor,
    refundedMinor: (await finishCancellation(deps, ctx.orgId, written, by, run)).toCardMinor,
    currency: d.currency,
  }));
}

/** What cancelling would leave of a direct stay today; null when it cannot be cancelled here. */
export async function cancelTerms(
  ctx: ActorCtx,
  d: ReservationDetail,
  today: string,
): Promise<StayEnding | null> {
  if (!choicesOf(d, today).cancel || !ownBooking(d.otaName)) return null;
  return cancellationToday(await engineDeps(), ctx.tx, ctx.orgId, d.id);
}
