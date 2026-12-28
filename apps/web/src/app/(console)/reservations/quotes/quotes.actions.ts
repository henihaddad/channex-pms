"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  makeQuote,
  previewQuote,
  quoteForm,
  quoteLines,
  quoteView,
  quotesEndingToday,
  stepQuote,
  type QuoteAnswer,
  type QuoteForm,
  type QuoteLine,
  type QuoteOutcome,
  type QuotePreview,
  type QuoteStep,
  type QuoteView,
} from "@/server/quotes";
import { withPermission, type ActorCtx } from "@/server/with-permission";

const id = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const wish = z.object({
  id: id.nullable(),
  /** The listing the quote was for until now: moving it to another one touches both. */
  was: id.nullable(),
  propertyId: id,
  ratePlanId: id,
  arrivalDate: day,
  departureDate: day,
  adults: z.number().int().min(1).max(50),
  children: z.number().int().min(0).max(50),
  price: z.union([
    z.object({ typed: z.string().max(20) }),
    z.object({ off: z.number().int().min(0).max(90) }),
  ]),
  extras: z.array(z.object({ id, quantity: z.number().int().min(1).max(50), free: z.boolean() })),
  payNow: z.union([
    z.enum(["listing", "nothing", "all"]),
    z.object({ percentBps: z.number().int().min(1).max(10_000) }),
  ]),
  validDays: z.number().int().min(0).max(60).nullable(),
});
const text = (max: number) => z.string().trim().max(max);
const terms = wish.extend({
  guest: z.object({
    name: text(80),
    surname: text(80),
    email: text(200).nullable(),
    phone: text(40).nullable(),
  }),
  language: z.string().regex(/^[a-z]{2}$/),
  words: text(1000),
  keepFree: z.boolean(),
  remind: z.boolean(),
  how: z.enum(["mail", "self"]),
});

const atListings = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string; was: string | null }) =>
    i.was === null || i.was === i.propertyId
      ? { kind: "property" as const, id: i.propertyId }
      : { kind: "organization" as const, id: "" },
};
const page = (quoteId: string, done?: QuoteOutcome): string =>
  `/reservations/quotes/${quoteId}${done ? `?done=${done}` : ""}`;
const refresh = () => {
  revalidatePath("/reservations", "layout");
  revalidatePath("/calendar", "layout");
};

/** Every quote, those that wait for an answer first. */
export const loadQuotes = withPermission<[], QuoteLine[]>(
  "booking:read",
  { scope: "organization", audit: false },
  (ctx) => quoteLines(ctx),
);

/** For the Today page. */
export const loadQuotesEndingToday = withPermission<[], QuoteLine[]>(
  "booking:read",
  { scope: "organization", audit: false },
  (ctx) => quotesEndingToday(ctx),
);

export const loadQuoteForm = withPermission<[{ id: string | null }], QuoteForm>(
  "booking:create",
  { scope: "organization", schema: z.object({ id: id.nullable() }), audit: false },
  (ctx, i) => quoteForm(ctx, i.id),
);

/** One quote with its guest and its address: for those who could have written it. */
export const loadQuote = withPermission<[{ id: string }], QuoteView>(
  "booking:create",
  { scope: "organization", schema: z.object({ id }), audit: false },
  (ctx, i) => quoteView(ctx, i.id),
);

export type QuoteWishInput = z.infer<typeof wish>;
export type QuoteTermsInput = z.infer<typeof terms>;

export const previewQuoteAction = withPermission<[QuoteWishInput], QuoteAnswer<QuotePreview>>(
  "booking:create",
  { ...atListings, schema: wish, audit: false },
  (ctx, i) => previewQuote(ctx, i),
);

/** Saves a quote, new or changed, and goes to its page. */
export const saveQuoteAction = withPermission<[QuoteTermsInput], QuoteAnswer>(
  "booking:create",
  {
    ...atListings,
    schema: terms,
    subject: (i) => ({ kind: "stay_quote", id: i.id ?? "new" }),
    redact: ["guest", "words"],
  },
  async (ctx, i) => {
    const made = await makeQuote(ctx, i, i.how);
    if (!made.ok) return made;
    refresh();
    ctx.goTo(page(made.id, i.how === "mail" ? "sent" : "saved"));
    return { ok: true };
  },
);

const quoteIn = (fd: FormData) => ({
  id: String(fd.get("quoteId")),
  propertyId: String(fd.get("propertyId")),
});
const fromForm = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({
    kind: "property" as const,
    id: quoteIn(fd).propertyId,
  }),
  subject: (fd: FormData) => ({ kind: "stay_quote", id: quoteIn(fd).id }),
};
/** Back to the quote, which says what was done or why it was not. */
async function step(ctx: ActorCtx, fd: FormData, what: QuoteStep, done: QuoteOutcome) {
  const quote = quoteIn(fd);
  const r = await stepQuote(ctx, quote, what);
  refresh();
  if (!r.ok) ctx.goTo(`${page(quote.id)}?problem=${r.code}`);
  else ctx.goTo(r.bookingId ? `/reservations/${r.bookingId}` : page(quote.id, done));
}

export const sendQuoteAction = withPermission<[FormData], void>(
  "booking:create",
  fromForm,
  (ctx, fd) => step(ctx, fd, { do: "send" }, "again"),
);

const days = (fd: FormData): number => Math.min(60, Math.max(1, Number(fd.get("days")) || 1));
export const extendQuoteAction = withPermission<[FormData], void>(
  "booking:create",
  fromForm,
  (ctx, fd) => step(ctx, fd, { do: "extend", days: days(fd) }, "extended"),
);

export const withdrawQuoteAction = withPermission<[FormData], void>(
  "booking:create",
  fromForm,
  (ctx, fd) => step(ctx, fd, { do: "withdraw" }, "withdrawn"),
);

/** The guest said yes some other way. */
export const bookQuoteAction = withPermission<[FormData], void>(
  "booking:create",
  fromForm,
  (ctx, fd) => step(ctx, fd, { do: "book", mail: fd.get("mail") === "1" }, "saved"),
);
