import { getTranslations } from "next-intl/server";
import { z } from "zod";
import type { PayNow, StayQuoteExtra, StayQuoteStanding } from "@pms/core";
import type { StayQuoteProblem } from "@pms/jobs";
import { HttpProblem } from "../errors";
import {
  makeQuote,
  previewQuote,
  quoteForm,
  quoteHomes,
  quoteLines,
  quoteView,
  stepQuote,
  type QuoteTerms,
} from "../quotes";
import type { ActorCtx } from "../with-permission";
import { op } from "./op";

/**
 * Quotes for the host's assistant and scripts (spec 10 §10.5b, spec 04 §4.7a): a price of their
 * own for one guest behind a link, who still has to answer, and what to do about it.
 */

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const STATE: Record<StayQuoteStanding, string> = {
  open: "waiting for the guest",
  accepted: "booked",
  withdrawn: "taken back by the host",
  ended: "its time is up",
  gone: "somebody else has the dates",
};

const refused = async (code: StayQuoteProblem, detail = ""): Promise<HttpProblem> => {
  const t = await getTranslations({ locale: "en", namespace: "quotes.problems" });
  return code === "not_found"
    ? new HttpProblem(404, code, "Not found")
    : new HttpProblem(409, code, t(code), detail || undefined);
};

export const listQuotes = op({
  name: "list_quotes",
  title: "See the quotes that were given to guests",
  description:
    "Prices that the host offered to one guest behind a link, those that wait for an answer first and the one that ends next on top: for whom, which home and dates, the total, until when it is good, whether the dates are kept free, and whether the guest opened it. Use it for 'who still has to answer?' and before chasing somebody up.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    show: z.enum(["waiting", "all"]).default("waiting").describe("all: also booked and over"),
    propertyId: id.optional(),
  }),
  rest: { method: "GET", path: "/api/v1/quotes" },
  run: async (ctx, i) => ({
    quotes: (
      await quoteLines(ctx, { openOnly: i.show === "waiting", propertyId: i.propertyId ?? null })
    ).map((q) => ({
      id: q.id,
      propertyId: q.propertyId,
      home: q.home,
      guest: q.guest,
      arrivalDate: q.arrival,
      departureDate: q.departure,
      guests: q.guests,
      totalMinor: q.totalMinor,
      currency: q.currency,
      state: STATE[q.standing],
      goodUntil: q.validUntil,
      datesKeptFree: q.kept,
      sentAt: q.sentAt,
      openedAt: q.seenAt,
      bookedAt: q.acceptedAt,
      reservationId: q.bookingId,
    })),
  }),
});

/** The extras by the names a person uses for them. */
async function extrasOf(
  ctx: ActorCtx,
  propertyId: string,
  asked: ReadonlyArray<{ name: string; quantity: number; free: boolean }>,
): Promise<StayQuoteExtra[]> {
  if (asked.length === 0) return [];
  const sold = (await quoteForm(ctx, null)).extras[propertyId] ?? [];
  return asked.map((a) => {
    const e = sold.find((x) => x.name.toLowerCase() === a.name.toLowerCase());
    if (!e)
      throw new HttpProblem(
        422,
        "unknown_extra",
        `This listing does not sell “${a.name}”`,
        sold.length ? `It sells: ${sold.map((x) => x.name).join(", ")}` : "It sells no extras",
      );
    return { id: e.id, quantity: a.quantity, free: a.free };
  });
}

const payNowOf = (percent: number | undefined): PayNow =>
  percent === undefined
    ? "listing"
    : percent === 0
      ? "nothing"
      : percent === 100
        ? "all"
        : { percentBps: percent * 100 };

export const createQuote = op({
  name: "create_quote",
  title: "Offer one guest a price of their own",
  description:
    "Makes a quote: a page behind a link with the home, the dates, the price line by line and a button to book it, good for some days, with the dates kept free on every channel meanwhile if keepDatesFree is true. The price of the nights starts from the listing's own direct price; give percentOff or nightsMinor for another one. Taxes and extras are added on top by the listing's rules. send: true writes to the guest in their language; otherwise you get the link to pass on. When the dates are taken, the answer names other homes that are free. Get ratePlanId from list_properties.",
  permission: "booking:create",
  scope: "property",
  write: true,
  destructive: true,
  redact: ["firstName", "surname", "email", "phone", "message"],
  resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  subject: () => ({ kind: "stay_quote", id: "new" }),
  schema: z.object({
    propertyId: id,
    ratePlanId: id,
    arrivalDate: day.describe("First night (check-in day), YYYY-MM-DD"),
    departureDate: day.describe("Check-out day, YYYY-MM-DD"),
    adults: z.number().int().min(1).max(50),
    children: z.number().int().min(0).max(50).default(0),
    percentOff: z
      .number()
      .int()
      .min(0)
      .max(90)
      .default(0)
      .describe("So many percent less than the listing's direct price"),
    nightsMinor: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("What all the nights cost together, before taxes and extras; beats percentOff"),
    extras: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(120),
          quantity: z.number().int().min(1).max(50).default(1),
          free: z.boolean().default(false).describe("Included without a price"),
        }),
      )
      .max(20)
      .default([]),
    payNowPercent: z
      .number()
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe("Paid when they book; leave out for what the listing always asks for"),
    firstName: z.string().trim().min(1).max(80),
    surname: z.string().trim().max(80).default(""),
    email: z.string().email().optional(),
    phone: z.string().trim().max(40).optional(),
    language: z.enum(["en", "fr", "es", "pt", "ar"]).default("en"),
    message: z
      .string()
      .trim()
      .max(1000)
      .default("")
      .describe("The host's own words above the offer"),
    goodForDays: z.number().int().min(0).max(60).default(3).describe("0: until tonight"),
    keepDatesFree: z.boolean().default(true),
    remind: z.boolean().default(true).describe("Remind the guest once on the last day"),
    send: z.boolean().default(false).describe("Write to the guest now; needs an email address"),
  }),
  rest: { method: "POST", path: "/api/v1/quotes", status: 201 },
  run: async (ctx, i) => {
    const terms: QuoteTerms = {
      id: null,
      propertyId: i.propertyId,
      ratePlanId: i.ratePlanId,
      arrivalDate: i.arrivalDate,
      departureDate: i.departureDate,
      adults: i.adults,
      children: i.children,
      price: i.nightsMinor === undefined ? { off: i.percentOff } : { minor: i.nightsMinor },
      extras: await extrasOf(ctx, i.propertyId, i.extras),
      payNow: payNowOf(i.payNowPercent),
      validDays: i.goodForDays,
      guest: {
        name: i.firstName,
        surname: i.surname,
        email: i.email ?? null,
        phone: i.phone ?? null,
      },
      language: i.language,
      words: i.message,
      keepFree: i.keepDatesFree,
      remind: i.remind,
    };
    const made = await makeQuote(ctx, terms, i.send ? "mail" : "self");
    if (!made.ok)
      throw await refused(made.code, made.code === "taken" ? await freeElsewhere(ctx, terms) : "");
    const { row, listMinor, url } = await quoteView(ctx, made.id);
    return {
      quoteId: made.id,
      url,
      sent: i.send,
      totalMinor: row.quote.totalMinor,
      payWhenBookingMinor: row.quote.dueNowMinor,
      currency: row.quote.currency,
      bookingSiteAsksMinor: listMinor,
      goodUntil: row.validUntil,
      datesKeptFree: row.hold !== null,
    };
  },
});

/** Where else the guest could stay on these dates, for whoever has to answer them. */
async function freeElsewhere(ctx: ActorCtx, terms: QuoteTerms): Promise<string> {
  const p = await previewQuote(ctx, terms);
  if (!p.ok) return "";
  if (p.others.length === 0) return `Taken: ${p.taken.join(", ")}. No other home is free`;
  const homes = new Map((await quoteHomes(ctx)).map((h) => [h.roomTypeId, h]));
  const free = p.others.flatMap((o) => {
    const h = homes.get(o.roomTypeId);
    return h
      ? [
          `${h.name} (propertyId ${h.propertyId}, ratePlanId ${h.ratePlanId}${o.priceMinor === null ? "" : `, ${o.priceMinor.toString()} ${o.currency} minor units for the nights`})`,
        ]
      : [];
  });
  return `Taken: ${p.taken.join(", ")}. Free on all these dates: ${free.join("; ")}`;
}

export const updateQuote = op({
  name: "update_quote",
  title: "Give a quote more time, send it again, take it back or book it",
  description:
    "Does one thing with a quote. extend: good for so many more days from today, and the guest's link works again if its time was up. send_again: the same email once more. withdraw: the dates open again and the link says that the offer is gone. book: the guest said yes some other way, so the reservation is made at the quote's price without a payment, and confirmEmail decides whether they get the confirmation. The price and the dates of a quote are changed in the console, under the same link.",
  permission: "booking:create",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  subject: (i) => ({ kind: "stay_quote", id: i.quoteId }),
  schema: z.object({
    quoteId: id,
    propertyId: id.describe("Property id of the quote"),
    action: z.enum(["extend", "send_again", "withdraw", "book"]),
    days: z.number().int().min(1).max(60).default(2).describe("For extend"),
    confirmEmail: z.boolean().default(false).describe("For book"),
  }),
  rest: { method: "POST", path: "/api/v1/quotes/{id}", idKey: "quoteId" },
  run: async (ctx, i) => {
    const done = await stepQuote(
      ctx,
      { id: i.quoteId, propertyId: i.propertyId },
      i.action === "extend"
        ? { do: "extend", days: i.days }
        : i.action === "book"
          ? { do: "book", mail: i.confirmEmail }
          : { do: i.action === "withdraw" ? "withdraw" : "send" },
    );
    if (!done.ok) throw await refused(done.code);
    const { line } = await quoteView(ctx, i.quoteId);
    return {
      quoteId: i.quoteId,
      state: STATE[line.standing],
      goodUntil: line.validUntil,
      datesKeptFree: line.kept,
      reservationId: done.bookingId,
    };
  },
});
