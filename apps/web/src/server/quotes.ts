import {
  Money,
  quoteStanding,
  rankOtherListings,
  type Extra,
  type PayNow,
  type Quote,
  type SiteRefusal,
  type StayQuoteExtra,
  type StayQuoteStanding,
} from "@pms/core";
import {
  DrizzleDoubleBookingRepository,
  DrizzleStayQuoteRepository,
  rawRows,
  sql,
  type QuoteGuest,
  type StayQuoteRow,
  type Tx,
} from "@pms/db";
import {
  bookQuote,
  draftQuote,
  extendQuote,
  offerView,
  quoteHandedOver,
  quotesOnTheirLastDay,
  quoteUrl,
  saveQuote,
  sendQuote,
  StayQuoteError,
  withdrawQuote,
  type EngineDeps,
  type StayQuoteDraft,
  type StayQuoteProblem,
} from "@pms/jobs";
import { decimalToMinor } from "../lib/amounts";
import { engineDeps } from "./booking-engine";
import { notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Quotes for one guest, for the console and the API (spec 10 §10.5b; personas: the reservations
 * agent and the owner-operator): what one can be made of, what it says while it is being typed,
 * and what can be done with it afterwards. The rules live in `@pms/core` and `@pms/jobs`.
 */

/** A home as the form offers it: a rate plan, named by what tells it from the others. */
export interface QuoteHome {
  ratePlanId: string;
  propertyId: string;
  roomTypeId: string;
  name: string;
  currency: string;
  sleeps: number;
}

export interface QuoteForm {
  homes: QuoteHome[];
  /** What each listing sells beside the nights. */
  extras: Record<string, Array<Pick<Extra, "id" | "name" | "priceMinor" | "per">>>;
  /** Whether a guest can pay online at all. */
  takesMoney: boolean;
  today: string;
  /** The quote that is being changed. */
  quote: StayQuoteRow | null;
}

/** What somebody typed. */
export interface QuoteWish {
  id: string | null;
  propertyId: string;
  ratePlanId: string;
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  /** What the nights cost in all, or so many percent less than on the booking site. */
  price: { typed: string } | { minor: number } | { off: number };
  extras: StayQuoteExtra[];
  payNow: PayNow;
  /** Null leaves the end as it is. */
  validDays: number | null;
}

export interface QuoteTerms extends QuoteWish {
  guest: QuoteGuest;
  language: string;
  words: string;
  keepFree: boolean;
  remind: boolean;
}

export interface QuotePreview {
  quote: Quote;
  nights: number;
  /** The listing's own direct price for the nights; null when its rules would not sell them. */
  listMinor: number | null;
  /** Its booking site is on, so somebody could really pay that price. */
  siteOn: boolean;
  /** Why it would not, apart from nights that are taken. */
  refusals: SiteRefusal[];
  taken: string[];
  /** Homes that are free on all these nights, when this one is not: best first. */
  others: Array<{ roomTypeId: string; priceMinor: number | null; currency: string }>;
  validUntil: string;
  timezone: string;
}

export type QuoteAnswer<T = unknown> = ({ ok: true } & T) | { ok: false; code: StayQuoteProblem };

/** What a page says after something was done with a quote (`?done=`). */
export const QUOTE_OUTCOMES = ["sent", "saved", "again", "extended", "withdrawn"] as const;
export type QuoteOutcome = (typeof QUOTE_OUTCOMES)[number];

const OTHERS = 4;
/** Somebody typed it: a whole address or none. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const repo = (ctx: ActorCtx, deps: EngineDeps) =>
  new DrizzleStayQuoteRepository(ctx.tx, ctx.orgId, deps.crypto);

/** Done, or which rule said no; then nothing that was written on the way stays. */
async function answered<T extends object>(
  ctx: ActorCtx,
  run: (tx: Tx) => Promise<T>,
): Promise<QuoteAnswer<T>> {
  try {
    return { ok: true, ...(await ctx.tx.transaction((tx) => run(tx))) };
  } catch (e) {
    if (e instanceof StayQuoteError) return { ok: false, code: e.code };
    throw e;
  }
}

/** "Chiado Loft", or with the room and the rate where a listing has more than one. */
const nameOf = (r: {
  property: string;
  room: string;
  plan: string;
  rooms: number;
  plans: number;
}): string =>
  [r.property, r.rooms > 1 ? r.room : null, r.plans > 1 ? r.plan : null]
    .filter((x) => x !== null)
    .join(" · ");

export const homeOf = (q: Pick<StayQuoteRow, "property" | "roomType" | "multiUnit">): string =>
  q.multiUnit ? `${q.property} · ${q.roomType}` : q.property;

export async function quoteHomes(ctx: ActorCtx): Promise<QuoteHome[]> {
  const rows = await rawRows<{
    ratePlanId: string;
    propertyId: string;
    roomTypeId: string;
    property: string;
    room: string;
    plan: string;
    rooms: number;
    plans: number;
    currency: string;
    sleeps: number;
  }>(
    ctx.tx,
    sql`select rp.id as "ratePlanId", p.id as "propertyId", rt.id as "roomTypeId", p.title as property, rt.title as room,
          rp.title as plan, rp.currency, rt.max_occupancy as sleeps,
          (select count(*)::int from room_type x where x.property_id = p.id and x.archived_at is null) as rooms,
          (select count(*)::int from rate_plan x where x.room_type_id = rt.id and x.archived_at is null) as plans
        from rate_plan rp join room_type rt on rt.id = rp.room_type_id join property p on p.id = rt.property_id
        where rp.archived_at is null and rt.archived_at is null and p.archived_at is null
        order by p.title, rt.title, rp.parent_rate_plan_id is not null, rp.title, rp.id`,
  );
  return rows.map((r) => ({
    ratePlanId: r.ratePlanId,
    propertyId: r.propertyId,
    roomTypeId: r.roomTypeId,
    name: nameOf(r),
    currency: r.currency,
    sleeps: r.sleeps,
  }));
}

export async function quoteForm(ctx: ActorCtx, id: string | null): Promise<QuoteForm> {
  const deps = await engineDeps();
  const quote = id ? await repo(ctx, deps).get(id, deps.clock.now().toString()) : null;
  if (id && !quote) throw notFound();
  const extras: QuoteForm["extras"] = {};
  for (const { property_id, ...e } of await rawRows<{
    property_id: string;
    id: string;
    name: string;
    priceMinor: number;
    per: Extra["per"];
  }>(
    ctx.tx,
    sql`select property_id, id, name, price_minor::float8 as "priceMinor", per from extra where active order by name, id`,
  ))
    (extras[property_id] ??= []).push(e);
  return {
    homes: await quoteHomes(ctx),
    extras,
    takesMoney: deps.payments.kind !== "unconfigured",
    today: deps.clock.today("UTC").toString(),
    quote,
  };
}

/** The quote as it would be, with the listing that the permission was given for. */
async function drafted(
  deps: EngineDeps,
  ctx: ActorCtx,
  tx: Tx,
  i: QuoteWish,
): Promise<StayQuoteDraft & { nightsMinor: number }> {
  const [plan] = await rawRows<{ property_id: string; currency: string }>(
    tx,
    sql`select property_id, currency from rate_plan where id = ${i.ratePlanId}`,
  );
  if (plan?.property_id !== i.propertyId) throw notFound();
  const old = i.id
    ? await new DrizzleStayQuoteRepository(tx, ctx.orgId, deps.crypto).get(
        i.id,
        deps.clock.now().toString(),
      )
    : null;
  if (i.id && !old) throw notFound();
  const at = (nightsMinor: number | null) =>
    draftQuote(deps, tx, ctx.orgId, { ...i, nightsMinor }, old);
  if (!("off" in i.price)) {
    const typed = "minor" in i.price ? i.price.minor : decimalToMinor(i.price.typed, plan.currency);
    if (typed == null) throw new StayQuoteError("price", "That is not an amount");
    return { ...(await at(typed)), nightsMinor: typed };
  }
  const site = await at(null);
  if (i.price.off === 0) return { ...site, nightsMinor: site.quote.roomMinor };
  // a price somebody says on the telephone has no cents
  const unit = 10 ** Money.exponent(plan.currency);
  const less = Math.round((site.quote.roomMinor * (100 - i.price.off)) / 100 / unit) * unit;
  return { ...(await at(less)), nightsMinor: less };
}

/** What the guest would get, while it is still being typed. */
export async function previewQuote(
  ctx: ActorCtx,
  i: QuoteWish,
): Promise<QuoteAnswer<QuotePreview>> {
  const deps = await engineDeps();
  return answered(ctx, async (tx) => {
    const d = await drafted(deps, ctx, tx, i);
    return {
      quote: d.quote,
      nights: d.site.nights,
      listMinor: d.listMinor,
      siteOn: d.siteOn,
      refusals: d.site.refusals.filter((r) => r.code !== "taken"),
      taken: d.taken,
      others: d.site.free ? [] : await otherHomes(deps, ctx, tx, i, d),
      validUntil: d.validUntil,
      timezone: d.timezone,
    };
  });
}

async function otherHomes(
  deps: EngineDeps,
  ctx: ActorCtx,
  tx: Tx,
  i: QuoteWish,
  d: StayQuoteDraft,
): Promise<QuotePreview["others"]> {
  const free = await new DrizzleDoubleBookingRepository(tx, ctx.orgId, deps.crypto).freeListings({
    listingId: d.roomTypeId,
    from: i.arrivalDate,
    to: i.departureDate,
    except: [],
  });
  const [home] = await rawRows<{ sleeps: number }>(
    tx,
    sql`select max_occupancy as sleeps from room_type where id = ${d.roomTypeId}`,
  );
  const usual = Object.values(d.site.nightly).reduce((a, b) => a + b, 0);
  return rankOtherListings(free, {
    guests: i.adults + i.children,
    booked: home?.sleeps ?? 1,
    paidMinor: usual || null,
    currency: d.quote.currency,
  })
    .slice(0, OTHERS)
    .map((o) => ({ roomTypeId: o.listingId, priceMinor: o.priceMinor, currency: o.currency }));
}

/** Saves a quote and brings it to the guest: by our mail, or by whoever saved it. */
export async function makeQuote(
  ctx: ActorCtx,
  i: QuoteTerms,
  how: "mail" | "self",
): Promise<QuoteAnswer<{ id: string }>> {
  const deps = await engineDeps();
  return answered(ctx, async (tx) => {
    if (i.guest.email ? !EMAIL.test(i.guest.email) : how === "mail")
      throw new StayQuoteError("no_address", "There is no email address to write to");
    const { nightsMinor } = await drafted(deps, ctx, tx, i);
    const id = await saveQuote(
      deps,
      tx,
      ctx.orgId,
      { ...i, nightsMinor, words: i.words || null },
      { id: i.id, userId: ctx.actor.type === "user" ? ctx.userId : null },
    );
    if (how === "mail") await sendQuote(deps, tx, ctx.orgId, id);
    else await quoteHandedOver(deps, tx, ctx.orgId, id);
    return { id };
  });
}

/** One line of the list. */
export interface QuoteLine {
  id: string;
  propertyId: string;
  guest: string;
  home: string;
  arrival: string;
  departure: string;
  guests: number;
  totalMinor: number;
  currency: string;
  standing: StayQuoteStanding;
  /** The nights are kept free for them right now. */
  kept: boolean;
  validUntil: string;
  timezone: string;
  sentAt: string | null;
  seenAt: string | null;
  acceptedAt: string | null;
  bookingId: string | null;
}

const guestName = (g: QuoteGuest | null): string => (g ? `${g.name} ${g.surname}`.trim() : "");

export const lineOf = (q: StayQuoteRow, nowIso: string): QuoteLine => ({
  id: q.id,
  propertyId: q.propertyId,
  guest: guestName(q.guest),
  home: homeOf(q),
  arrival: q.arrivalDate,
  departure: q.departureDate,
  guests: q.adults + q.children,
  totalMinor: q.quote.totalMinor,
  currency: q.quote.currency,
  standing: quoteStanding(q, q.free, nowIso),
  kept: q.state === "open" && q.hold !== null,
  validUntil: q.validUntil,
  timezone: q.timezone,
  sentAt: q.sentAt,
  seenAt: q.seenAt,
  acceptedAt: q.acceptedAt,
  bookingId: q.bookingId,
});

export async function quoteLines(
  ctx: ActorCtx,
  q: { propertyId?: string | null; openOnly?: boolean; limit?: number } = {},
): Promise<QuoteLine[]> {
  const deps = await engineDeps();
  const nowIso = deps.clock.now().toString();
  return (await repo(ctx, deps).list(nowIso, q)).map((r) => lineOf(r, nowIso));
}

/** Quotes nobody answered whose last day this is, where the listing is: the last chance to ask. */
export async function quotesEndingToday(ctx: ActorCtx): Promise<QuoteLine[]> {
  const deps = await engineDeps();
  const nowIso = deps.clock.now().toString();
  return (await quotesOnTheirLastDay(deps, ctx.tx, ctx.orgId)).map((r) => lineOf(r, nowIso));
}

export interface QuoteView {
  row: StayQuoteRow;
  line: QuoteLine;
  /** The price that is crossed out for the guest at this moment. */
  listMinor: number | null;
  /** The guest's address; null once nobody can need it. */
  url: string | null;
  now: string;
}

export async function quoteView(ctx: ActorCtx, id: string): Promise<QuoteView> {
  const deps = await engineDeps();
  const nowIso = deps.clock.now().toString();
  const offer = await offerView(deps, ctx.tx, ctx.orgId, id);
  if (!offer) throw notFound();
  return {
    row: offer.quote,
    line: lineOf(offer.quote, nowIso),
    listMinor: offer.listMinor,
    url: await quoteUrl(deps, ctx.tx, ctx.orgId, id),
    now: nowIso,
  };
}

/** The quote is of the listing that the permission was given for. */
async function assertAt(ctx: ActorCtx, i: { id: string; propertyId: string }): Promise<void> {
  const [q] = await rawRows<{ property_id: string }>(
    ctx.tx,
    sql`select property_id from stay_quote where id = ${i.id}`,
  );
  if (q?.property_id !== i.propertyId) throw notFound();
}

export type QuoteStep =
  | { do: "send" }
  | { do: "extend"; days: number }
  | { do: "withdraw" }
  | { do: "book"; mail: boolean };

/** Everything that can be done with a quote that is out there. */
export async function stepQuote(
  ctx: ActorCtx,
  i: { id: string; propertyId: string },
  step: QuoteStep,
): Promise<QuoteAnswer<{ bookingId: string | null }>> {
  await assertAt(ctx, i);
  const deps = await engineDeps();
  return answered(ctx, async (tx) => {
    if (step.do === "send") await sendQuote(deps, tx, ctx.orgId, i.id);
    else if (step.do === "extend") await extendQuote(deps, tx, ctx.orgId, i.id, step.days);
    else if (step.do === "withdraw") await withdrawQuote(deps, tx, ctx.orgId, i.id);
    else
      return {
        bookingId: await bookQuote(deps, tx, ctx.orgId, i.id, { mail: step.mail, by: ctx.userId }),
      };
    return { bookingId: null };
  });
}
