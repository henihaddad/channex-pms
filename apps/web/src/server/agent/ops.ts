import { z } from "zod";
import { hasLeft, nightEdits, nightRange, splitFullName, type InboxView } from "@pms/core";
import {
  DrizzleChannelRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  DrizzleSyncHealthRepository,
  loadAllSharing,
  loadGrid,
  rawRows,
  sql,
  SHIPPED_VIEWS,
  inTurn,
  type MessageFile,
} from "@pms/db";
import { priceStaffStay, type StaffPrice } from "@pms/jobs";
import { given } from "@/api/given";
import { onSale, type AvailCell, type Kept } from "@/components/calendar-shared";
import type { ActorCtx } from "../with-permission";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { applyCellEdits } from "../ari";
import { assertThreadInProperty, messaging, providerLabel, queueDelivery } from "../inbox";
import { clashesOf, whereabouts } from "../moves";
import { askedToStayOn } from "../opportunities";
import { portfolioToday } from "../portfolio-day";
import { cancelDirectBooking, createStaffBooking } from "../reservations";
import { byProperty, day, hour, id, op, type Op } from "./op";
import {
  activateChannel,
  connectAirbnb,
  importAirbnbListingOp,
  listAirbnbListings,
  pauseChannel,
  resumeChannel,
  loadEarlierReservations,
} from "./channel-ops";
import {
  CONVERSATION_OPS,
  deliverOrWait,
  departure,
  openQuestions,
  readingOf,
} from "./conversation-ops";
import { ANSWER_OPS } from "./answer-ops";
import { CALENDAR_OPS } from "./calendar-ops";
import { FEE_OPS } from "./fee-ops";
import { GUEST_OPS, guestFor } from "./guest-ops";
import { GUIDE_OPS } from "./guide-ops";
import { MONEY_OPS, paymentsOf } from "./money-ops";
import { MOVE_OPS } from "./move-ops";
import { OPPORTUNITY_OPS } from "./opportunity-ops";
import { PRICING_OPS } from "./pricing-ops";
import { REPORT_OPS } from "./report-ops";
import { REQUEST_OPS } from "./request-ops";
import { RULE_OPS } from "./rule-ops";
import { STAY_OPS } from "./stay-ops";
import { WORK_OPS } from "./work-ops";

// ---- shared bits -------------------------------------------------------------------------

const limit = (max: number, dflt: number) => given(z.number().int().min(1).max(max)).default(dflt);
const MAX_CALENDAR_NIGHTS = 62;

/** The rate plans a range edit touches: the ones named, else every base plan of the property. */
async function ratePlansFor(ctx: ActorCtx, propertyId: string, named?: string[]) {
  if (named?.length) return named;
  const rows = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from rate_plan where property_id = ${propertyId} and parent_rate_plan_id is null and archived_at is null order by title, id`,
  );
  if (rows.length === 0)
    throw new HttpProblem(404, "not_found", "No rate plan in this property", "Check propertyId");
  return rows.map((r) => r.id);
}

/** A range of nights → cell edits → the calendar's one edit path (version check, undo, push). */
async function editNights(
  ctx: ActorCtx,
  i: { propertyId: string; ratePlanIds?: string[]; firstNight: string; lastNight: string },
  values: Parameters<typeof nightEdits>[0]["values"],
) {
  const ratePlanIds = await ratePlansFor(ctx, i.propertyId, i.ratePlanIds);
  const edits = nightEdits({
    ratePlanIds,
    firstNight: i.firstNight,
    lastNight: i.lastNight,
    values,
  });
  if (!edits.ok) throw new HttpProblem(422, edits.error.code, edits.error.message);
  // "manual": what a person (or their assistant) set; a rate import never overwrites it (spec 06 §6.5b)
  const r = await applyCellEdits(ctx, i.propertyId, edits.value, "manual");
  return {
    applied: r.undoId !== null,
    propertyId: i.propertyId,
    ratePlanIds,
    firstNight: i.firstNight,
    lastNight: i.lastNight,
    cells: edits.value.length,
    set: values,
    undoId: r.undoId,
    note: "Saved locally and queued for every connected channel; get_sync_health shows delivery.",
  };
}

const nightsInput = {
  propertyId: id.describe("Property id from list_properties"),
  ratePlanIds: z
    .array(id)
    .max(20)
    .optional()
    .describe("Rate plans to change; omit for every base rate plan of the property"),
  firstNight: day.describe("First night to change, YYYY-MM-DD"),
  lastNight: day.describe("Last night to change (included), YYYY-MM-DD"),
};

// ---- properties and calendar ---------------------------------------------------------------

export const listProperties = op({
  name: "list_properties",
  title: "List properties",
  description:
    "List every property (listing) the host manages, with its currency, time zone, the channels it is live on, and its room types and rate plans. A room type with madeOf is the same rooms as those parts: selling one closes the others. Call this first: the ids it returns are what the other tools take.",
  permission: "property:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/properties/inventory" },
  run: async (ctx) => {
    const props = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list();
    const rts = await rawRows<{ id: string; property_id: string; title: string; n: number }>(
      ctx.tx,
      sql`select id, property_id, title, count_of_rooms as n from room_type where archived_at is null order by title, id`,
    );
    const rps = await rawRows<{
      id: string;
      room_type_id: string;
      title: string;
      parent_rate_plan_id: string | null;
    }>(
      ctx.tx,
      sql`select id, room_type_id, title, parent_rate_plan_id from rate_plan where archived_at is null order by title, id`,
    );
    const { parts } = await loadAllSharing(ctx.tx);
    return props.map((p) => ({
      id: p.id,
      title: p.title,
      kind: p.kind,
      state: p.state,
      currency: p.currency,
      timezone: p.timezone,
      city: p.city,
      channels: (p as { channels?: string[] }).channels ?? [],
      roomTypes: rts
        .filter((r) => r.property_id === p.id)
        .map((r) => ({
          id: r.id,
          title: r.title,
          units: r.n,
          madeOf: parts
            .filter((x) => x.wholeId === r.id)
            .map((x) => ({ roomTypeId: x.partId, units: x.units })),
          ratePlans: rps
            .filter((x) => x.room_type_id === r.id)
            .map((x) => ({ id: x.id, title: x.title, derivedFrom: x.parent_rate_plan_id })),
        })),
    }));
  },
});

const HELD_BACK = {
  notice: "too_late",
  window: "too_far_ahead",
  preparation: "between_stays",
} as const satisfies Record<NonNullable<Kept["why"]>, string>;

/** Night by night what guests can book, and only where it differs what the rules keep (spec 06 §6.4). */
function roomsOf(cells: readonly AvailCell[]) {
  const heldBack = cells.flatMap((c) => {
    const why = c[4]?.why;
    const rooms = c[1] - onSale(c);
    return why && rooms > 0 ? [[c[0], { rooms, why: HELD_BACK[why] }] as const] : [];
  });
  const directOnly = cells.flatMap((c) => {
    const rooms = Math.min(onSale(c), c[4]?.direct ?? 0);
    return rooms > 0 ? [[c[0], rooms] as const] : [];
  });
  return {
    available: Object.fromEntries(cells.map((c) => [c[0], onSale(c)])),
    ...(heldBack.length > 0 && { heldBack: Object.fromEntries(heldBack) }),
    ...(directOnly.length > 0 && { directOnly: Object.fromEntries(directOnly) }),
  };
}

export const getCalendar = op({
  name: "get_calendar",
  title: "Read the calendar",
  description: `Read prices, availability and restrictions night by night for a date range (at most ${String(MAX_CALENDAR_NIGHTS)} nights). Prices are integers in minor units of the property's currency (12000 = 120.00). "available" is the number of rooms a guest can still book that night; "heldBack" lists free rooms the booking rules keep from guests and why (too_late to book, too_far_ahead, between_stays), which the host can still book; "directOnly" lists rooms offered on the host's own site but on no channel. "stopSell": true means the night is closed on every channel.`,
  permission: "ari:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property; omit for all"),
    firstNight: day.describe("First night, YYYY-MM-DD"),
    lastNight: day.describe("Last night (included), YYYY-MM-DD"),
  }),
  rest: { method: "GET", path: "/api/v1/ari/calendar" },
  run: async (ctx, i) => {
    const range = nightRange(i.firstNight, i.lastNight);
    if (!range.ok) throw new HttpProblem(422, range.error.code, range.error.message);
    if (range.value.nights() > MAX_CALENDAR_NIGHTS)
      throw new HttpProblem(
        422,
        "nights.too_many",
        `At most ${String(MAX_CALENDAR_NIGHTS)} nights per read`,
      );
    const grid = await loadGrid(ctx.tx, {
      dateFrom: i.firstNight,
      dateTo: i.lastNight,
      ...(i.propertyId ? { propertyIds: [i.propertyId] } : {}),
    });
    return {
      firstNight: i.firstNight,
      lastNight: i.lastNight,
      properties: grid.map((p) => ({
        id: p.id,
        title: p.title,
        currency: p.currency,
        roomTypes: p.roomTypes.map((rt) => ({
          id: rt.id,
          title: rt.title,
          ...roomsOf(rt.cells),
          ratePlans: rt.ratePlans.map((rp) => ({
            id: rp.id,
            title: rp.title,
            derivedFrom: rp.parentRatePlanId,
            nights: rp.cells.map(([date, v, sync]) => ({
              date,
              priceMinor: v.rate ?? null,
              ...(v.minStay !== undefined ? { minStay: v.minStay } : {}),
              ...(v.maxStay ? { maxStay: v.maxStay } : {}),
              stopSell: v.stopSell ?? false,
              ...(v.closedToArrival ? { closedToArrival: true } : {}),
              ...(v.closedToDeparture ? { closedToDeparture: true } : {}),
              sync,
            })),
          })),
        })),
      })),
    };
  },
});

export const setPrices = op({
  name: "set_prices",
  title: "Set nightly prices",
  description:
    "Set the nightly price for a range of nights, on every channel the property is connected to. The price is an integer in minor units of the property's currency: 12000 means 120.00. Applies immediately; derived rate plans follow their parent.",
  permission: "ari:update_rate",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    ...nightsInput,
    priceMinor: given(z.number().int().min(0).max(100_000_000)).describe(
      "Price per night in minor units (cents): 12000 = 120.00",
    ),
  }),
  rest: { method: "PUT", path: "/api/v1/ari/prices" },
  run: (ctx, i) => editNights(ctx, i, { rate: i.priceMinor }),
});

export const setAvailability = op({
  name: "set_availability",
  title: "Open or close nights",
  description:
    "Open or close a range of nights for sale on every channel (a stop-sell restriction on each rate plan). open=false blocks the nights, for the owner's own stay or maintenance; open=true sells them again. Existing reservations are not touched.",
  permission: "ari:update_restriction",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    ...nightsInput,
    open: z.boolean().describe("true to sell the nights, false to close them"),
  }),
  rest: { method: "PUT", path: "/api/v1/ari/availability" },
  run: (ctx, i) => editNights(ctx, i, { stopSell: !i.open }),
});

export const setMinStay = op({
  name: "set_min_stay",
  title: "Set minimum stay",
  description:
    "Set the minimum number of nights a stay must have, for stays that include these nights, on every channel. 1 removes the minimum.",
  permission: "ari:update_restriction",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    ...nightsInput,
    minStay: given(z.number().int().min(1).max(365)).describe("Minimum nights, 1 to 365"),
  }),
  rest: { method: "PUT", path: "/api/v1/ari/min-stay" },
  run: (ctx, i) => editNights(ctx, i, { minStay: i.minStay }),
});

// ---- reservations --------------------------------------------------------------------------

const VIEWS = Object.keys(SHIPPED_VIEWS) as [string, ...string[]];
const reservationsRepo = async (ctx: ActorCtx) =>
  new DrizzleReservationRepository(ctx.tx, ctx.orgId, (await container()).crypto);

export const listReservations = op({
  name: "list_reservations",
  title: "List or search reservations",
  description:
    "List reservations, newest arrival first. Use a view for the usual questions (arrivals_today, departures_today, in_stay, arriving_this_week, balance_due, cancelled), or filter by property, dates and status, or search by guest name or booking code with q. Amounts are integers in minor units: totalMinor is everything the guest pays for the stay, balanceMinor what they still have to pay the host (below 0: to be given back).",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    view: z.enum(VIEWS).optional().describe("A ready-made filter"),
    propertyId: id.optional(),
    dateType: z
      .enum(["arrival", "departure", "stay", "booked"])
      .optional()
      .describe("What from/to apply to (default arrival)"),
    from: day.optional(),
    to: day.optional(),
    status: z.enum(["new", "modified", "cancelled", "active"]).optional(),
    q: z.string().max(100).optional().describe("Guest name or booking code"),
    limit: limit(100, 25),
    offset: given(z.number().int().min(0)).default(0),
  }),
  rest: { method: "GET", path: "/api/v1/reservations" },
  run: async (ctx, i) => {
    const today = await portfolioToday(ctx);
    const repo = await reservationsRepo(ctx);
    const { rows, total } = await repo.list(i, today);
    return {
      today,
      total,
      reservations: rows.map((r) => ({
        id: r.id,
        code: r.otaReservationCode,
        propertyId: r.propertyId,
        property: r.propertyTitle,
        channel: r.otaName,
        status: r.status,
        arrival: r.arrivalDate,
        departure: r.departureDate,
        nights: r.nights,
        guest: r.guestFullName,
        guestId: r.guestId,
        adults: r.adults,
        children: r.children,
        currency: r.currency,
        totalMinor: r.stayTotalMinor,
        balanceMinor: r.balanceMinor,
        unit: r.unitNames,
      })),
    };
  },
});

export const getReservation = op({
  name: "get_reservation",
  title: "Read a reservation",
  description:
    "Read one reservation: guest names, party, what the team wrote about this guest at any stay and whether the host does not want them back (more in get_guest), when they are expected and what they asked for, room and rate plan, meals and promotions the channel sold it with, what cancelling costs there, nightly amounts, what the guest pays in all (totalMinor) and still owes the host (balanceMinor), what came in, what is still to come and what happens next with it (payments), the damage deposit, payment collection, whether it was moved away from the place the channel sold, and its history of changes from the channel.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ reservationId: id }),
  rest: { method: "GET", path: "/api/v1/reservations/{id}", idKey: "reservationId" },
  run: async (ctx, i) => {
    const repo = await reservationsRepo(ctx);
    const d = await repo.detail(i.reservationId);
    if (!d) throw new HttpProblem(404, "not_found", "Reservation not found");
    const [money] = (await repo.list({ bookingId: d.id, limit: 1 }, await portfolioToday(ctx)))
      .rows;
    const { moved } = await whereabouts(ctx, { bookingId: d.id, propertyId: d.propertyId });
    return {
      id: d.id,
      code: d.otaReservationCode,
      propertyId: d.propertyId,
      property: d.propertyTitle,
      channel: d.otaName,
      status: d.status,
      arrival: d.arrivalDate,
      departure: d.departureDate,
      // the person, whichever channel their other stays came through
      guest: await guestFor(ctx, d.guest?.id ?? null),
      // said last by the channel, by the guest or by the team
      expectedAt: d.arrivalHour,
      checkInFrom: d.checkInTime,
      askedFor: [...d.wishes.booking, ...d.wishes.form],
      currency: d.currency,
      totalMinor: money?.stayTotalMinor ?? d.totalAmountMinor,
      balanceMinor: money?.balanceMinor ?? 0,
      payments: await paymentsOf(ctx, d, money?.paidMinor ?? 0),
      commissionMinor: d.otaCommissionMinor,
      paymentCollect: d.paymentCollect,
      // on which terms the channel sold it, in the channel's own words
      soldWith: {
        meals: d.terms.meals,
        promotions: d.terms.promotions,
        cancelling: d.terms.cancelling,
        aboutPayment: d.terms.paymentInstructions,
      },
      // the channel sold another place than the one the guest is in
      moved: moved && {
        channelStillShows: moved.soldAs,
        at: moved.at,
        by: moved.byName,
        guestToldAt: moved.toldAt,
        canMoveBack: moved.wayBack,
      },
      rooms: d.rooms.map((r) => ({
        roomTypeId: r.roomTypeId,
        roomType: r.roomTypeTitle,
        ratePlanId: r.ratePlanId,
        ratePlan: r.ratePlanTitle,
        guests: r.guestNames.map((g) => `${g.name} ${g.surname}`.trim()),
        adults: r.occupancy.adults,
        children: r.occupancy.children,
        unit: r.unitName,
        stayState: r.stayState,
        nights: r.days,
      })),
      history: d.revisions.map((r) => ({
        at: r.insertedAt,
        type: r.revisionType,
        what: r.timelineText,
      })),
    };
  },
});

/** Who stays, where and when, and what this guest is let off: the same for a price and a booking. */
const directStay = {
  propertyId: id,
  roomTypeId: id,
  ratePlanId: id,
  arrivalDate: day.describe("First night (check-in day), YYYY-MM-DD"),
  departureDate: day.describe("Check-out day, YYYY-MM-DD"),
  adults: given(z.number().int().min(1).max(50)),
  children: given(z.number().int().min(0).max(50)).default(0),
  pets: given(z.number().int().min(0).max(20)).default(0),
  totalMinor: given(z.number().int().min(0))
    .optional()
    .describe(
      "Everything the guest pays in minor units, fees and taxes inside, when the host agreed a figure. Leave it out to follow the price list.",
    ),
  leaveOff: z
    .string()
    .max(1000)
    .optional()
    .describe(
      "Ids of the charges this guest does not pay, separated by commas (the `charges` of quote_stay)",
    ),
};
const listOf = (text: string | undefined) =>
  (text ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** The price of a direct stay as the API says it: the total, what it is made of, when it is due. */
function stayPriceOf(p: StaffPrice) {
  const x = p.priced;
  return {
    currency: p.currency,
    nights: p.nights,
    totalMinor: x?.totalMinor ?? null,
    nightsMinor: x ? x.roomMinor : null,
    discountMinor: x?.discount?.amountMinor ?? 0,
    charges: p.charges.map((c) => ({
      id: c.id,
      name: c.fee ? (c.fee.name ?? `${c.fee.kind.replace("_", " ")} fee`) : "city tax",
      amountMinor: c.amountMinor,
      leftOff: c.waived,
    })),
    vatMinor: x?.vatMinor ?? 0,
    vatIncluded: x?.vatIncluded ?? false,
    payments: p.plan.map((d) => ({ dueOn: d.dueOn, amountMinor: d.amountMinor, for: d.name })),
  };
}

export const quoteStay = op({
  name: "quote_stay",
  title: "Price a direct stay",
  description:
    "What a direct stay would cost and whether it can be booked, without booking it: the total with every fee, tax and discount, when each amount is due, and what stands in the way. `blocked` cannot be booked; `ownRules` are the property's own rules (minimum stay, closed arrival) that the host may set aside. `guestOfLinkedCalendar` names the site whose guest has exactly these nights: booking them types that guest in. Get roomTypeId and ratePlanId from list_properties.",
  permission: "ari:read",
  scope: "property",
  write: false,
  resolveScope: byProperty,
  schema: z.object(directStay),
  rest: { method: "GET", path: "/api/v1/pricing/quote" },
  run: async (ctx, i) => {
    const p = await priceStaffStay(await container(), ctx.tx, ctx.orgId, {
      ...i,
      totalMinor: i.totalMinor ?? null,
      waived: listOf(i.leaveOff),
    });
    return {
      bookable: p.priced !== null && p.broken.length === 0,
      blocked: p.blocked,
      ownRules: p.broken,
      guestOfLinkedCalendar: p.typesIn && {
        linkedCalendarId: p.typesIn.linkId,
        site: p.typesIn.site,
      },
      tooManyGuestsFor: p.crowded?.sleeps ?? null,
      ...stayPriceOf(p),
    };
  },
});

export const createReservation = op({
  name: "create_reservation",
  title: "Create a direct reservation",
  description:
    "Book a stay directly (a phone or repeat guest, no OTA). Checks availability and the property's rules first and blocks the nights on every channel. For exactly the nights of a guest in a linked calendar it is that guest's booking, with a name and a price. arrivalDate is the first night, departureDate the check-out day. Priced like the property's website, fees and taxes included, unless totalMinor is given; quote_stay shows the price first. Writes to the guest only when sendConfirmation or askForPayments is true: ask the host before setting them.",
  permission: "booking:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: () => ({ kind: "booking", id: "new" }),
  redact: ["guestName", "email", "phone", "askedFor", "note"],
  schema: z.object({
    ...directStay,
    guestName: z.string().trim().min(3).max(200).describe("First name and surname"),
    email: z.string().email().optional(),
    phone: z.string().max(40).optional(),
    guestId: id.optional().describe("The guest on file who books again, as find_guests answers it"),
    evenIfNotWanted: z
      .boolean()
      .default(false)
      .describe(
        "The host marked this guest as “Do not host again”: true only after they read why and still want the booking",
      ),
    language: z.string().max(8).optional(),
    setRulesAside: z
      .boolean()
      .default(false)
      .describe("Book although it breaks the property's own rules (`ownRules` of quote_stay)"),
    sendConfirmation: z
      .boolean()
      .default(false)
      .describe("Email the guest the confirmation and the link to their booking page"),
    askForPayments: z
      .boolean()
      .default(false)
      .describe("Email the guest a payment link on the day each amount is due"),
    expectedAt: hour.optional().describe("When the guest is expected, HH:MM, if they said so"),
    askedFor: z
      .string()
      .max(2000)
      .optional()
      .describe("What the guest asked for (a cot, a quiet room), one wish per line"),
    note: z.string().max(2000).optional().describe("Internal note on the reservation"),
  }),
  rest: { method: "POST", path: "/api/v1/reservations", status: 201 },
  run: async (ctx, i) => {
    const guest = splitFullName(i.guestName);
    if (!guest) throw new HttpProblem(422, "guest_name", "Give the guest's first name and surname");
    if ((i.sendConfirmation || i.askForPayments) && !i.email)
      throw new HttpProblem(422, "guest_email", "Give the guest's email to write to them");
    const r = await createStaffBooking(ctx, {
      ...i,
      guest,
      despite: i.evenIfNotWanted || undefined,
      totalMinor: i.totalMinor ?? null,
      waived: listOf(i.leaveOff),
      allowBroken: i.setRulesAside,
      confirm: i.sendConfirmation,
      askGuest: i.askForPayments,
      payment: "later",
      source: "staff",
    });
    if (!r.ok && r.unwanted)
      throw new HttpProblem(409, "guest_not_wanted", r.error, r.unwanted.why, {
        guestId: r.unwanted.person,
      });
    if (!r.ok) throw new HttpProblem(422, "not_sellable", r.error, r.reasons.join("; "));
    return { reservationId: r.bookingId, status: "new", ...stayPriceOf(r.price) };
  },
});

export const cancelReservation = op({
  name: "cancel_reservation",
  title: "Cancel a direct reservation",
  description:
    "Cancel a direct reservation (one created here, by phone or walk-in) and reopen its nights on every channel. The guest keeps owing the cancellation policy's fee unless waiveFee is true, and what they paid beyond it goes back to their card at once. Writes to the guest only when sendConfirmation is true: ask the host before setting it. OTA reservations (Airbnb, Booking.com…) must be cancelled on the OTA; this tool refuses them.",
  permission: "booking:cancel",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  schema: z.object({
    reservationId: id,
    propertyId: id,
    waiveFee: z
      .boolean()
      .default(false)
      .describe("Cancel free of charge, whatever the policy says"),
    sendConfirmation: z
      .boolean()
      .default(false)
      .describe("Email the guest that the booking is cancelled, what is kept and what goes back"),
  }),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/cancel",
    idKey: "reservationId",
  },
  run: async (ctx, i) => ({
    reservationId: i.reservationId,
    status: "cancelled",
    ...(await cancelDirectBooking(ctx, i.reservationId, i.propertyId, {
      waiveFee: i.waiveFee,
      tell: i.sendConfirmation,
    })),
  }),
});

// ---- conversations -------------------------------------------------------------------------

const INBOX: [InboxView, ...InboxView[]] = [
  "needs_reply",
  "all",
  "breaching_sla",
  "inquiries",
  "arriving",
  "in_house",
  "closed",
];

export const listConversations = op({
  name: "list_conversations",
  title: "List guest conversations",
  description:
    "List guest conversations from every channel (Airbnb, Booking.com, direct email). filter=needs_reply (default) gives the ones waiting for the host, most urgent first; all gives every open one. Each has the last message preview, what the guest asks for (asks), how urgent it is and the reservation it belongs to. needsAnswer false: the guest only said thank you. automaticAnswerAt: an answer goes out by itself then, unless somebody answers first.",
  permission: "message:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    filter: z.enum(INBOX).default("needs_reply"),
    propertyId: id.optional(),
    q: z.string().max(100).optional().describe("Search guest name, text or tag"),
    limit: limit(50, 20),
  }),
  rest: { method: "GET", path: "/api/v1/conversations" },
  run: async (ctx, i) => {
    const nowIso = new Date().toISOString();
    const rows = await (
      await messaging(ctx)
    ).list({
      view: i.filter,
      userId: ctx.userId,
      nowIso,
      propertyId: i.propertyId ?? null,
      search: i.q ?? null,
    });
    return {
      filter: i.filter,
      total: rows.length,
      conversations: rows.slice(0, i.limit).map((t) => ({
        id: t.id,
        propertyId: t.propertyId,
        property: t.propertyTitle,
        channel: providerLabel(t.provider),
        guest: t.guestName,
        language: t.triage?.language ?? t.guestLanguage,
        kind: t.kind,
        state: t.state,
        unread: t.unreadCount,
        lastMessage: t.preview || (t.previewFile ? `[${t.previewFile}]` : ""),
        lastMessageAt: t.lastMessageAt,
        ...readingOf(t),
        replyDueAt: t.firstResponseDueAt,
        reservationId: t.bookingId,
        arrival: t.arrivalDate,
        departure: t.departureDate,
      })),
    };
  },
});

/** Whoever may read the conversation reads its files with the same key. */
const fileOf = (f: MessageFile) => ({
  name: f.filename,
  type: f.contentType,
  url: `/api/v1/attachments/${f.id}`,
});

export const readConversation = op({
  name: "read_conversation",
  title: "Read a conversation",
  description:
    "Read a guest conversation: every message in order (guest, host, automation, internal notes) with the photos and documents that came with it, the reservation it belongs to, and open: what the guest is waiting to hear, the fact the calendar, the booking or the house guide gives for each question, the possible answers in the guest's language, suggestedReply, the whole reply already written from those facts, and automatic: whether an answer goes out by itself and when, or why it is left to a person (null: the property does not answer by itself, or that is not decided yet). Prefer those facts over guesses; where hostDecides is true, ask the host. Door codes stay covered (fact door_code, shown as •••1): the guest reads theirs on their own page and in the host's automatic message, never from you. Reading here does not mark it read for the team.",
  permission: "message:read",
  scope: "organization",
  write: false,
  subject: (i) => ({ kind: "message_thread", id: i.conversationId }),
  schema: z.object({ conversationId: id, limit: limit(200, 50) }),
  rest: { method: "GET", path: "/api/v1/conversations/{id}", idKey: "conversationId" },
  run: async (ctx, i) => {
    const d = await (await messaging(ctx)).detail(i.conversationId, new Date().toISOString());
    if (!d) throw new HttpProblem(404, "not_found", "Conversation not found");
    return {
      id: d.id,
      propertyId: d.propertyId,
      property: d.propertyTitle,
      channel: providerLabel(d.provider),
      guest: d.guestName,
      language: d.guestLanguage,
      state: d.state,
      reservation: d.booking,
      ...readingOf(d),
      open: await openQuestions(ctx, d),
      messages: d.messages.slice(-i.limit).map((m) => ({
        id: m.id,
        at: m.sentAt,
        from: m.kind === "note" ? "note" : m.direction === "inbound" ? "guest" : m.authorType,
        author: m.authorName,
        text: m.body,
        ...(m.assist?.automatic ? { answeredByItself: true } : {}),
        ...(m.attachments.length > 0 ? { files: m.attachments.map(fileOf) } : {}),
        ...(m.deliveryState ? { delivery: m.deliveryState } : {}),
        ...(m.scheduledFor && !hasLeft(m) ? { sendAt: m.scheduledFor } : {}),
      })),
    };
  },
});

const threadWrite = {
  scope: "property" as const,
  resolveScope: byProperty,
  subject: (i: { conversationId: string }) => ({ kind: "message_thread", id: i.conversationId }),
  redact: ["text"],
};
const threadInput = {
  conversationId: id,
  propertyId: id.describe("The conversation's propertyId"),
  text: z.string().trim().min(1).max(5000),
};

export const sendMessage = op({
  name: "send_message",
  title: "Send a message to the guest",
  description:
    "Send a reply to the guest in a conversation. It goes out through the channel the guest booked on (Airbnb, Booking.com, Expedia), or by email when they booked directly or their channel has no messages, as the host. Sent immediately unless sendAt says when: write it as the final message, in the guest's language. If it promises an hour or a repair, also call agree_hours or report_problem.",
  permission: "message:send",
  ...threadWrite,
  write: true,
  destructive: true,
  schema: z.object({
    ...threadInput,
    sendAt: z.iso
      .datetime({ offset: true })
      .optional()
      .describe("When it should leave, 2026-12-28T09:00:00+01:00; omit to send now"),
    holdIfGuestWrites: z
      .boolean()
      .default(true)
      .describe("With sendAt: keep it back if the guest writes again before then"),
    askedToStayLongerFor: id
      .optional()
      .describe(
        "When this message asks a guest to stay longer: the reservationId of that `extend` opportunity, so that it is not suggested again",
      ),
  }),
  rest: { method: "POST", path: "/api/v1/conversations/{id}/messages", idKey: "conversationId" },
  run: async (ctx, i) => {
    const t = await assertThreadInProperty(ctx, i.conversationId, i.propertyId);
    const now = new Date();
    const scheduledFor = departure(i.sendAt, now);
    const messageId = await (
      await messaging(ctx)
    ).queueGuestMessage(i.conversationId, {
      authorType: "staff",
      authorId: ctx.userId,
      body: i.text,
      sentAt: now.toISOString(),
      scheduledFor,
      holdIfReply: i.holdIfGuestWrites,
    });
    if (i.askedToStayLongerFor)
      await askedToStayOn(ctx, {
        bookingId: i.askedToStayLongerFor,
        propertyId: i.propertyId,
        messageId,
      });
    return {
      messageId,
      delivery: await deliverOrWait(ctx, messageId, scheduledFor),
      ...(scheduledFor ? { sendAt: scheduledFor } : {}),
      channel: providerLabel(t.provider),
    };
  },
});

export const addNote = op({
  name: "add_note",
  title: "Add an internal note",
  description:
    'Add an internal note to a conversation, for the team only: the guest never sees it. Use it to leave context ("guest asked for late check-out, owner agreed").',
  permission: "message:send",
  ...threadWrite,
  write: true,
  schema: z.object(threadInput),
  rest: { method: "POST", path: "/api/v1/conversations/{id}/notes", idKey: "conversationId" },
  run: async (ctx, i) => {
    await assertThreadInProperty(ctx, i.conversationId, i.propertyId);
    const noteId = await (
      await messaging(ctx)
    ).addNote(i.conversationId, ctx.userId, i.text, new Date().toISOString());
    return { noteId };
  },
});

// ---- reviews -------------------------------------------------------------------------------

export const listReviews = op({
  name: "list_reviews",
  title: "List guest reviews",
  description:
    "List guest reviews from the channels, newest first. filter=needs_reply gives the ones still waiting for a host response. rating is out of 10 (Airbnb's stars are doubled).",
  permission: "review:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    filter: z.enum(["all", "needs_reply"]).default("all"),
    propertyId: id.optional(),
    maxRating: given(z.number().int().min(0).max(10))
      .optional()
      .describe("Only ratings up to this"),
    limit: limit(100, 20),
  }),
  rest: { method: "GET", path: "/api/v1/reviews" },
  run: async (ctx, i) => {
    const rows = await (
      await messaging(ctx)
    ).listReviews({
      propertyId: i.propertyId ?? null,
      maxRating: i.maxRating ?? null,
      responseState: i.filter === "needs_reply" ? "pending" : null,
    });
    return {
      total: rows.length,
      reviews: rows.slice(0, i.limit).map((r) => ({
        id: r.id,
        propertyId: r.propertyId,
        property: r.propertyTitle,
        channel: providerLabel(r.provider),
        rating: r.rating,
        guest: r.guestName,
        text: r.body,
        receivedAt: r.receivedAt,
        canReply: r.canRespond,
        replyDueAt: r.responseDueAt,
        reply: r.response,
        reservationId: r.bookingId,
      })),
    };
  },
});

export const replyToReview = op({
  name: "reply_to_review",
  title: "Reply to a review",
  description:
    "Publish the host's public response to a guest review on the channel. Public and usually final: keep it short, gracious and specific.",
  permission: "review:respond",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "review", id: i.reviewId }),
  schema: z.object({
    reviewId: id,
    propertyId: id.describe("The review's propertyId"),
    text: z.string().trim().min(1).max(5000),
  }),
  rest: { method: "POST", path: "/api/v1/reviews/{id}/reply", idKey: "reviewId" },
  run: async (ctx, i) => {
    const repo = await messaging(ctx);
    const review = (await repo.listReviews({ propertyId: i.propertyId })).find(
      (r) => r.id === i.reviewId,
    );
    if (!review) throw new HttpProblem(404, "not_found", "Review not found in this property");
    if (!review.canRespond)
      throw new HttpProblem(422, "unsupported", "This channel does not accept responses");
    const responseId = await repo.queueReviewResponse(review.id, i.text, ctx.userId);
    await queueDelivery(ctx, `review:${responseId}`);
    return { responseId, delivery: "queued" };
  },
});

// ---- channels, sync, today -----------------------------------------------------------------

export const listChannels = op({
  name: "list_channels",
  title: "List channel connections",
  description:
    "List the OTA connections (Airbnb, Booking.com, Expedia…) per property: state, whether it is active, the last push, any error, nights the channel refused, and whether the reservations the channel had before it was connected were brought in (earlierReservations: waiting, asked, refused, by_hand when this channel never hands them over, or null when nobody asked). Sites linked by their calendar only are in list_calendar_links.",
  permission: "channel:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/channels" },
  run: async (ctx) =>
    (await new DrizzleChannelRepository(ctx.tx, ctx.orgId).health()).map((c) => ({
      id: c.id,
      propertyId: c.propertyId,
      property: c.propertyTitle,
      channel: c.adapterCode,
      state: c.state,
      active: c.isActive,
      lastPushAt: c.lastPushAt,
      lastError: c.lastError,
      earlierReservations: c.earlierState,
      failedNights: (c as { failedCells?: number }).failedCells ?? 0,
      pendingNights: (c as { pendingCells?: number }).pendingCells ?? 0,
      bookings30d: c.bookings30d,
      unmappedBookings: c.unmappedBookings,
    })),
});

export const getSyncHealth = op({
  name: "get_sync_health",
  title: "Check sync health",
  description:
    "Check that the channels match what is set here: nights pending, failed or differing from a channel, bookings received in the last day, the last push and the last check.",
  permission: "ari:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/sync-health" },
  run: async (ctx) => {
    const repo = new DrizzleSyncHealthRepository(ctx.tx, ctx.orgId);
    const [summary, differing] = await inTurn([
      () => repo.summary(new Date().toISOString()),
      () => repo.differing(),
    ]);
    const { perHour, ...rest } = summary;
    void perHour;
    return {
      ...rest,
      inSync: summary.failedCells + summary.conflictedCells === 0,
      differing: differing.slice(0, 25),
    };
  },
});

export const getToday = op({
  name: "get_today",
  title: "Today at a glance",
  description:
    "The day's summary: who arrives and leaves today, how many are in house, and what needs the host (rooms booked twice, conversations waiting for a reply, changed or unmapped reservations, nights a channel refused).",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/today" },
  run: async (ctx) => {
    const today = await portfolioToday(ctx);
    const repo = await reservationsRepo(ctx);
    const brief = (r: Awaited<ReturnType<typeof repo.list>>["rows"][number]) => ({
      reservationId: r.id,
      guest: r.guestFullName,
      property: r.propertyTitle,
      channel: r.otaName,
      nights: r.nights,
      unit: r.unitNames,
    });
    const [arrivals, departures, inStay, modified, unmapped] = await inTurn([
      () => repo.list({ view: "arrivals_today", limit: 50 }, today),
      () => repo.list({ view: "departures_today", limit: 50 }, today),
      () => repo.count({ view: "in_stay" }, today),
      () => repo.count({ view: "modified_since_yesterday" }, today),
      () => repo.count({ view: "unmapped" }, today),
    ]);
    const counts = await (await messaging(ctx)).counts(ctx.userId, new Date().toISOString());
    const sync = await new DrizzleSyncHealthRepository(ctx.tx, ctx.orgId).summary(
      new Date().toISOString(),
    );
    return {
      today,
      arrivals: arrivals.rows.filter((r) => r.status !== "cancelled").map(brief),
      departures: departures.rows.filter((r) => r.status !== "cancelled").map(brief),
      inHouse: inStay,
      needsYou: {
        doubleBookings: (await clashesOf(ctx)).filter((c) => !c.accepted).length,
        conversationsWaiting: counts.needsReply,
        conversationsPastDue: counts.breaching,
        reservationsChanged: modified,
        reservationsUnmapped: unmapped,
        nightsRefusedByChannel: sync.failedCells + sync.conflictedCells,
      },
    };
  },
});

/** Every operation, in the order the MCP server lists them. */
export const OPS: readonly Op[] = [
  getToday,
  listProperties,
  getCalendar,
  setPrices,
  setAvailability,
  setMinStay,
  ...RULE_OPS,
  ...PRICING_OPS,
  ...OPPORTUNITY_OPS,
  ...FEE_OPS,
  listReservations,
  getReservation,
  quoteStay,
  createReservation,
  ...STAY_OPS,
  ...MONEY_OPS,
  ...GUEST_OPS,
  cancelReservation,
  ...MOVE_OPS,
  ...REQUEST_OPS,
  listConversations,
  readConversation,
  sendMessage,
  ...CONVERSATION_OPS,
  addNote,
  ...ANSWER_OPS,
  ...GUIDE_OPS,
  listReviews,
  replyToReview,
  ...REPORT_OPS,
  ...WORK_OPS,
  listChannels,
  ...CALENDAR_OPS,
  getSyncHealth,
  connectAirbnb,
  listAirbnbListings,
  importAirbnbListingOp,
  activateChannel,
  pauseChannel,
  resumeChannel,
  loadEarlierReservations,
] as unknown as readonly Op[];
