import { z } from "zod";
import { Money } from "@pms/core";
import type { ActorCtx } from "../with-permission";
import { badRequest, notFound } from "../errors";
import { messaging } from "../inbox";
import {
  answerRequest,
  RequestAnswer,
  requestDesk,
  requestViews,
  resolutionOf,
  type RequestView,
} from "../requests";
import { byProperty, id, op } from "./op";

/** Airbnb guests who ask before they book, for the host's assistant (spec 04 §4.7a, spec 09 §9.12). */

const written = (r: RequestView) => ({
  requestId: r.id,
  propertyId: r.propertyId,
  place: r.place,
  kind: r.kind,
  state: r.state === "open" ? "waiting" : r.state,
  guest: r.guest,
  arrival: r.from,
  departure: r.to,
  ...(r.now ? { stayNow: { arrival: r.now.from, departure: r.now.to } } : {}),
  guests: r.people.guests,
  children: r.people.children,
  infants: r.people.infants,
  pets: r.people.pets,
  currency: r.currency,
  ...(r.kind === "inquiry" ? { payoutMinor: r.worthMinor } : { priceMinor: r.worthMinor }),
  ...(r.state === "open"
    ? {
        calendarMinor: r.calendarMinor,
        nightsFree: r.room?.free ?? null,
        ...(r.room?.by ? { takenBy: r.room.by } : {}),
        ...(r.room?.tight ? { closeToAnotherStay: true } : {}),
        lastMessage: r.said,
        minutesLeft: r.minutesLeft,
        ...(r.refused ? { lastAnswerRefused: r.refused } : {}),
      }
    : {}),
  ...(r.answered ? { answeredAt: r.answered.at, answeredBy: r.answered.by } : {}),
  ...(r.threadId ? { conversationId: r.threadId } : {}),
  ...(r.bookingId ? { reservationId: r.bookingId } : {}),
});

export const listBookingRequests = op({
  name: "list_booking_requests",
  title: "Airbnb guests who ask first",
  description:
    "Airbnb guests who ask before they book and wait for the host's answer: `inquiry` (a question about dates), `reservation_request` (a request to book), `alteration_request` (a change of a stay). Airbnb ends the first two after 24 hours, see `minutesLeft`; the one that ends first comes first. Each says what it is worth, what the calendar asks for the same nights (`calendarMinor`), whether they are free (`nightsFree`, `takenBy`) and what the guest wrote last. filter answered: what became of the latest others.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  schema: z.object({ filter: z.enum(["waiting", "answered"]).default("waiting") }),
  rest: { method: "GET", path: "/api/v1/requests" },
  run: async (ctx, i) => {
    const desk = await requestDesk(ctx);
    const rows = i.filter === "waiting" ? desk.waiting : desk.answered;
    return { total: rows.length, requests: rows.map(written) };
  },
});

async function oneRequest(ctx: ActorCtx, i: { propertyId: string; requestId: string }) {
  const row = await (await messaging(ctx)).request(i.requestId);
  if (!row || row.propertyId !== i.propertyId) throw notFound();
  return (await requestViews(ctx, [row]))[0]!;
}

export const answerBookingRequest = op({
  name: "answer_booking_request",
  title: "Answer an Airbnb request",
  description:
    "Answer one of list_booking_requests. reservation_request: `accept` (Airbnb charges the guest and confirms the stay) or `decline` (with `reason` and, if you like, `message` to the guest). inquiry: `preapprove` (at the listed price; `hold` keeps the nights free on Airbnb until the guest decides) or `offer` with `totalMinor`, the whole stay with the cleaning fee and every other fee, without taxes; an inquiry cannot be declined, write to the guest instead. alteration_request: `accept`, `decline` (the stay stays as it is) or `withdraw` (only a change the host proposed). An answer cannot be taken back: without confirm=true nothing is sent and the answer says what stands against it. Ask the host first.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "booking_request", id: i.requestId }),
  redact: ["message"],
  schema: RequestAnswer.omit({ total: true }).extend({
    propertyId: id,
    requestId: id.describe("From list_booking_requests"),
    totalMinor: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("For an offer: minor units, but whole units of the currency only (45000 = €450)"),
    confirm: z.boolean().default(false).describe("true: send it now"),
  }),
  looks: (i) => !i.confirm,
  rest: { method: "POST", path: "/api/v1/requests/{id}/answer", idKey: "requestId" },
  run: async (ctx, { confirm, totalMinor, ...i }) => {
    const r = await oneRequest(ctx, i);
    const unit = 10 ** Money.exponent(r.currency);
    if (totalMinor !== undefined && totalMinor % unit !== 0)
      throw badRequest(`Airbnb takes whole ${r.currency} only: round totalMinor`);
    const answer = {
      ...i,
      ...(totalMinor === undefined ? {} : { total: totalMinor / unit }),
    };
    if (confirm)
      return {
        sent: true,
        request: { ...written(r), state: (await answerRequest(ctx, answer)).state },
      };
    if (i.answer === "offer" && totalMinor === undefined)
      throw badRequest("An offer needs totalMinor");
    const takesUp = i.answer !== "decline" && i.answer !== "withdraw";
    return {
      sent: false,
      possible: r.state === "open" && resolutionOf(r.kind, answer) !== null,
      ...(takesUp && r.room && !r.room.free
        ? {
            against: `These nights are ${r.room.by ? `taken by ${r.room.by}` : "not free any more"}`,
          }
        : {}),
      request: written(r),
      note: "Nothing was sent. Call again with confirm=true once the host has said yes.",
    };
  },
});

export const REQUEST_OPS = [listBookingRequests, answerBookingRequest] as const;
