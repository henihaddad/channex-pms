import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { channelKey, channelTitle, type StayOffer } from "@pms/core";
import type { StayExtraRow } from "@pms/db";
import { openRequests, type ExtraWish, type OpenRequest } from "@pms/jobs";
import { whyText, wishText, type SayExtras } from "../../components/stay-extras-text";
import { badRequest, HttpProblem } from "../errors";
import { answerExtra, extraDeps, giveExtra, stayExtrasPanel } from "../stay-extras";
import { op } from "./op";

/**
 * Early check-in, late check-out, extra nights and the host's own extras for the host's
 * assistant and scripts (spec 10 §10.5a, spec 04 §4.7a): what the calendar really allows for a
 * stay, what guests wait for, and the same yes and no as in the console.
 */

const id = z.string().min(1).max(64);
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });

/** The console's words in English, the language an assistant is spoken to in here. */
const words = async () =>
  (await getTranslations({ locale: "en", namespace: "stayExtras" })) as unknown as SayExtras;

/** One offer with every choice it has now, in the words `add_stay_extra` takes back. */
function offer(o: StayOffer, t: SayExtras) {
  if (o.state === "closed")
    return { kind: o.kind, possible: false as const, because: whyText(o.why, t, "en") };
  return {
    kind: o.kind,
    possible: true as const,
    choices:
      o.kind === "extra_night"
        ? o.options.map((x) => ({
            side: x.side,
            nights: x.nights,
            arrival: x.arrivalDate,
            departure: x.departureDate,
            priceMinor: x.minor,
            usualPriceMinor: x.fullMinor,
          }))
        : o.options.map((x) => ({ day: o.day, time: x.time, priceMinor: x.minor })),
  };
}

const STATE: Record<StayExtraRow["state"], string> = {
  requested: "waiting for the host's answer",
  confirmed: "agreed",
  declined: "the host said no",
  withdrawn: "taken back by the guest",
  cancelled: "called off",
  lapsed: "not answered in time",
};

const extra = (e: StayExtraRow, t: SayExtras) => ({
  id: e.id,
  what: wishText(e, t, "en"),
  kind: e.kind,
  state: STATE[e.state],
  priceMinor: e.amountMinor,
  currency: e.currency,
  askedAt: e.requestedAt,
  ...(paidThere(e) ? { paidOn: channelTitle(e.channel) } : {}),
});

/** The money of these is asked for where the guest booked, never charged here. */
const paidThere = (e: StayExtraRow) =>
  e.amountMinor > 0 &&
  e.channel !== null &&
  (e.kind === "extra_night" || channelKey(e.channel) === "airbnb");

export const getStayExtras = op({
  name: "get_stay_extras",
  title: "See what can be added to a stay",
  description:
    "What a reservation can still have: an earlier check-in, a later check-out and extra nights, each with every hour or night that is really possible and its price with taxes, or the reason why not (other guests that day, taken nights). It is worked out from the calendar, the other guests' hours and the time a clean takes. Also the host's own extras (breakfast, transfer) and what was already asked for or agreed. Use it for 'can they check out at 14:00?' before promising anything.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ reservationId: id }),
  rest: { method: "GET", path: "/api/v1/reservations/{id}/extras", idKey: "reservationId" },
  run: async (ctx, i) => {
    const [panel, t] = await Promise.all([stayExtrasPanel(ctx, i.reservationId), words()]);
    if (!panel) throw new HttpProblem(404, "not_found", "Reservation not found");
    return {
      reservationId: panel.bookingId,
      propertyId: panel.propertyId,
      currency: panel.currency,
      channel: panel.channel ? channelTitle(panel.channel) : "direct",
      offers: panel.offers.map((o) => offer(o, t)),
      ownExtras: panel.own.map((e) => ({
        extraId: e.id,
        name: e.name,
        priceMinor: e.totalMinor,
      })),
      extras: panel.orders.map((e) => extra(e, t)),
    };
  },
});

const addInput = z.object({
  reservationId: id,
  propertyId: id.describe("Property id of the reservation"),
  kind: z.enum(["early_check_in", "late_check_out", "extra_night", "extra"]),
  time: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional()
    .describe("HH:MM, for early_check_in and late_check_out"),
  side: z
    .enum(["before", "after"])
    .optional()
    .describe("For extra_night: before or after the stay"),
  nights: z.number().int().min(1).max(14).optional().describe("For extra_night"),
  extraId: id.optional().describe("For extra: an extraId from get_stay_extras"),
  quantity: z.number().int().min(1).max(20).default(1).describe("For extra"),
  priceMinor: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Another price than the usual one, taxes included; 0 gives it for free"),
  tellGuest: z.boolean().default(true).describe("Send the guest a message in their language"),
});

function wishOf(i: z.output<typeof addInput>): ExtraWish {
  if (i.kind === "extra" && i.extraId)
    return { kind: i.kind, extraId: i.extraId, quantity: i.quantity };
  if (i.kind === "extra_night" && i.side)
    return { kind: i.kind, side: i.side, nights: i.nights ?? 1 };
  if ((i.kind === "early_check_in" || i.kind === "late_check_out") && i.time)
    return { kind: i.kind, time: i.time };
  throw badRequest(
    i.kind === "extra"
      ? "extraId is needed"
      : i.kind === "extra_night"
        ? "side is needed (before or after)"
        : "time is needed (HH:MM)",
  );
}

export const addStayExtra = op({
  name: "add_stay_extra",
  title: "Add an extra to a stay",
  description:
    "Give a guest something the host agreed to: an earlier check-in, a later check-out, extra nights, or one of the host's own extras. Only what get_stay_extras lists as possible is accepted. It moves the clean, changes the hours of the door code, puts the price on the bill and tells the guest in their language (tellGuest=false keeps quiet). Extra nights of a booking from Airbnb or Booking.com are refused: their dates are changed on the channel.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  schema: addInput,
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/extras",
    idKey: "reservationId",
    status: 201,
  },
  run: async (ctx, i) => {
    const row = await giveExtra(ctx, {
      propertyId: i.propertyId,
      bookingId: i.reservationId,
      wish: wishOf(i),
      amountMinor: i.priceMinor ?? null,
      tellGuest: i.tellGuest,
      source: "api",
    });
    return extra(row, await words());
  },
});

function request(r: OpenRequest, t: SayExtras) {
  const { order: o } = r;
  return {
    ...extra(o, t),
    reservationId: o.bookingId,
    propertyId: o.propertyId,
    listing: o.propertyTitle,
    guest: o.guestName,
    arrival: o.arrivalDate,
    departure: o.departureDate,
    possible: r.possible,
    ...(r.possible
      ? {}
      : {
          because: r.why ? whyText(r.why, t, "en") : "That hour is gone.",
          stillPossible: r.others,
        }),
  };
}

export const listExtraRequests = op({
  name: "list_extra_requests",
  title: "List what guests asked to add",
  description:
    "What guests asked to add to their stay and nobody answered yet (earlier check-in, later check-out, extra nights, the host's own extras), oldest first, each checked against the calendar right now: possible true can be answered with yes through answer_extra_request; otherwise the reason and the hours that still work are given.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/extras" },
  run: async (ctx) => {
    const [open, t] = await Promise.all([
      openRequests(await extraDeps(), ctx.tx, ctx.orgId),
      words(),
    ]);
    return { total: open.length, requests: open.map((r) => request(r, t)) };
  },
});

export const answerExtraRequest = op({
  name: "answer_extra_request",
  title: "Say yes or no to what a guest asked for",
  description:
    "Answer a request from list_extra_requests. A yes moves the clean, the door code and the bill; the guest gets the answer in their language either way. Be sure the host decided: ask first.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "stay_extra", id: i.requestId }),
  schema: z.object({
    requestId: id.describe("Request id from list_extra_requests"),
    propertyId: id.describe("Property id of the request"),
    yes: z.boolean(),
  }),
  rest: { method: "POST", path: "/api/v1/extras/{id}/answer", idKey: "requestId" },
  run: async (ctx, i) =>
    extra(
      await answerExtra(ctx, { propertyId: i.propertyId, id: i.requestId, yes: i.yes }),
      await words(),
    ),
});
