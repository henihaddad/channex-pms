import {
  baseUrl,
  byCharacter,
  dayIn,
  directDiscountMinor,
  goodUntil,
  guaranteeFor,
  LocalDate,
  quoteReminderDue,
  quoteStanding,
  siteStay,
  stayQuote,
  type Clock,
  type Crypto,
  type DomainEvent,
  type Id,
  type Mailer,
  type PayNow,
  type Quote,
  type SiteStay,
  type StayQuoteExtra,
  type StayQuoteStanding,
} from "@pms/core";
import {
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleStayQuoteRepository,
  enqueueOutbox,
  eraseOldQuoteGuests,
  quotesEndingSoon,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type QuoteGuest,
  type StayQuoteRow,
  type StorefrontProperty,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { fullNights } from "./availability.js";
import {
  directDiscountFor,
  EngineError,
  finalize,
  keepHold,
  lastNight,
  nightsAreFree,
  recountNights,
  takeNights,
  type EngineDeps,
} from "./booking-engine.js";
import { eachOrg, oneByOne } from "./each-org.js";
import { guestMoment, guestMoney } from "./guest-format.js";
import { daytime } from "./payment-requests.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";

/**
 * Quotes for one guest (spec 10 §10.5b): the host's own price for a stay, by a link that keeps
 * working when the price, the dates or the time change. The nights it keeps free are an ordinary
 * hold, and saying yes is the ordinary checkout, so there is one way to a booking and not two.
 */
export interface StayQuoteDeps {
  clock: Clock;
  crypto: Crypto;
  /** Public base URL. */
  appUrl?: string;
}

export type StayQuoteProblem =
  | "not_found"
  /** No night between the dates, or an arrival in the past. */
  | "dates"
  /** No price is known for the nights, and none was given. */
  | "price"
  /** A quote is for somebody: it needs a name. */
  | "guest"
  | "taken"
  | "no_address"
  /** The guest is at the payment: nothing changes under them. */
  | "paying"
  | "accepted"
  | "withdrawn"
  | "ended";

export class StayQuoteError extends Error {
  constructor(
    readonly code: StayQuoteProblem,
    message: string,
  ) {
    super(message);
    this.name = "StayQuoteError";
  }
}

const MINUTE = 60_000;
const DAY = 86_400_000;
/** As long as anybody who books on the site has. */
const CHECKOUT_MS = 15 * MINUTE;

const quotesOf = (deps: Pick<StayQuoteDeps, "crypto">, tx: Tx, orgId: string) =>
  new DrizzleStayQuoteRepository(tx, orgId, deps.crypto);
const engineOf = (deps: Pick<StayQuoteDeps, "crypto">, tx: Tx, orgId: string) =>
  new DrizzleBookingEngineRepository(tx, orgId, deps.crypto);
const nowOf = (deps: Pick<StayQuoteDeps, "clock">): string => deps.clock.now().toString();

// ---- working it out ------------------------------------------------------------------------------

export interface StayQuoteInput {
  ratePlanId: string;
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  childAges?: number[];
  /** What the nights cost in all; null takes what the booking site asks. */
  nightsMinor: number | null;
  extras: StayQuoteExtra[];
  payNow: PayNow;
  /** Until the end of which day from today it is good (0 is today); null leaves that as it is. */
  validDays: number | null;
}

export interface StayQuoteDraft {
  propertyId: string;
  property: string;
  roomTypeId: string;
  timezone: string;
  /** The nights as the booking site sees them, and why it would not sell them. */
  site: SiteStay;
  /** Nights on which nothing is left. */
  taken: string[];
  /** What a guest would pay there for the nights, its own discount taken off; null when it would not sell them. */
  listMinor: number | null;
  /** The listing is on a booking site: only then is its price one that somebody would really pay. */
  siteOn: boolean;
  quote: Quote;
  validUntil: string;
}

/** What a quote would say, before anything is written. `change` is the one that is being changed. */
export async function draftQuote(
  deps: Pick<StayQuoteDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  i: StayQuoteInput,
  change: StayQuoteRow | null = null,
): Promise<StayQuoteDraft> {
  const nowIso = nowOf(deps);
  const [plan] = await rawRows<{
    currency: string;
    room_type_id: string;
    property_id: string;
    property: string;
    timezone: string;
  }>(
    tx,
    sql`select rp.currency, rp.room_type_id, p.id as property_id, p.title as property, p.timezone
        from rate_plan rp join property p on p.id = rp.property_id
        where rp.id = ${i.ratePlanId} and rp.archived_at is null and p.archived_at is null`,
  );
  if (!plan) throw new StayQuoteError("not_found", "No such rate plan");
  const arrival = LocalDate.parse(i.arrivalDate);
  if (
    !arrival.isBefore(LocalDate.parse(i.departureDate)) ||
    arrival.isBefore(deps.clock.today(plan.timezone)) ||
    arrival.daysUntil(LocalDate.parse(i.departureDate)) > 365
  )
    throw new StayQuoteError("dates", "A stay needs a night, and an arrival that is still to come");

  const engine = engineOf(deps, tx, orgId);
  const full = await fullNights(tx, plan.room_type_id, {
    from: i.arrivalDate,
    to: lastNight(i.departureDate),
    nowIso,
    ...(change ? { exceptQuoteId: change.id } : {}),
  });
  const rooms = await engine.searchable(plan.property_id, i.arrivalDate, i.departureDate);
  const room = rooms.find((r) => r.roomTypeId === plan.room_type_id);
  const open = new Map<string, number>();
  for (let d = arrival; d.toString() < i.departureDate; d = d.plusDays(1))
    open.set(d.toString(), full.has(d.toString()) ? 0 : 1);
  const site = siteStay(
    { maxOccupancy: room?.maxOccupancy ?? 0, availability: open },
    room?.ratePlans.find((p) => p.ratePlanId === i.ratePlanId) ?? null,
    i,
  );
  const siteMinor = Object.values(site.nightly).reduce((a, b) => a + b, 0);
  const listMinor =
    site.refusals.length > 0
      ? null
      : siteMinor -
        directDiscountMinor(
          siteMinor,
          directDiscountFor(await engine.directPricing(plan.property_id), i, nowIso),
        );
  const nightsMinor = i.nightsMinor ?? listMinor ?? siteMinor;
  if (
    !Number.isSafeInteger(nightsMinor) ||
    nightsMinor < 0 ||
    (i.nightsMinor === null && !siteMinor)
  )
    throw new StayQuoteError("price", "Say what the nights cost");

  const settings = await engine.settings(plan.property_id);
  const catalogue = await engine.extras(plan.property_id);
  return {
    propertyId: plan.property_id,
    property: plan.property,
    roomTypeId: plan.room_type_id,
    timezone: plan.timezone,
    site,
    taken: [...full].sort(byCharacter),
    listMinor,
    siteOn: settings.enabled,
    quote: stayQuote({
      currency: plan.currency,
      nightly: site.nightly,
      nightsMinor,
      adults: i.adults,
      children: i.children,
      extras: i.extras.flatMap(({ id, quantity, free }) => {
        const extra = catalogue.find((e) => e.id === id && e.active);
        return extra && quantity > 0 ? [{ extra, quantity, free }] : [];
      }),
      taxes: settings.taxes,
      guarantee: guaranteeFor(i.payNow, settings.guarantee),
    }),
    validUntil:
      i.validDays === null && change && change.validUntil > nowIso
        ? earlier(change.validUntil, goodUntil(nowIso, 366, { ...i, timezone: plan.timezone }))
        : goodUntil(nowIso, i.validDays ?? 3, { ...i, timezone: plan.timezone }),
  };
}

const earlier = (a: string, b: string): string => (Date.parse(a) <= Date.parse(b) ? a : b);

// ---- what the host does with it --------------------------------------------------------------------

export interface StayQuoteTermsInput extends StayQuoteInput {
  guest: QuoteGuest;
  /** What the guest is written in, and the language of the confirmation. */
  language: string;
  /** The host's own words, or null for ours. */
  words: string | null;
  keepFree: boolean;
  /** Reminds the guest once, the day before it ends. */
  remind: boolean;
}

/**
 * Saves a quote, or other terms under the address the guest already has. A changed quote always
 * gets a hold of its own: a checkout that was open with the old price ends, instead of charging a
 * sum that the quote no longer says.
 */
export async function saveQuote(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  i: StayQuoteTermsInput,
  o: { id?: string | null; userId: string | null },
): Promise<string> {
  if (!i.guest.name.trim()) throw new StayQuoteError("guest", "Say who it is for");
  const quotes = quotesOf(deps, tx, orgId);
  const nowIso = nowOf(deps);
  const old = o.id ? await openToChange(deps, tx, orgId, o.id) : null;
  const d = await draftQuote(deps, tx, orgId, i, old);
  if (!d.site.free) throw new StayQuoteError("taken", "One of the nights is taken");
  const terms = {
    propertyId: d.propertyId,
    roomTypeId: d.roomTypeId,
    ratePlanId: i.ratePlanId,
    arrivalDate: i.arrivalDate,
    departureDate: i.departureDate,
    adults: i.adults,
    children: i.children,
    childAges: i.childAges ?? [],
    quote: d.quote,
    listMinor: d.listMinor,
    extras: i.extras,
    payNow: i.payNow,
    guest: i.guest,
    words: i.words?.trim() || null,
    language: i.language,
    validUntil: d.validUntil,
    keepFree: i.keepFree,
    remind: i.remind,
  };
  const before = old ? await giveUpHold(deps, tx, orgId, old.id) : null;
  if (old) await quotes.change(old.id, terms);
  const id = old?.id ?? (await quotes.create(terms, o.userId, nowIso));
  if (i.keepFree) await holdNights(deps, tx, orgId, { id, ...terms }, d.validUntil);
  if (before) await recountNights(tx, orgId, before, nowIso, "quote");
  return id;
}

/** A quote whose terms may change now, with nobody else changing or answering it meanwhile. */
async function openToChange(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<StayQuoteRow> {
  const quotes = quotesOf(deps, tx, orgId);
  await quotes.lock(id);
  const q = await quotes.get(id, nowOf(deps));
  if (!q) throw new StayQuoteError("not_found", "Quote not found");
  if (q.state === "accepted") throw new StayQuoteError("accepted", "It is booked already");
  if (q.hold?.paying) throw new StayQuoteError("paying", "The guest is paying right now");
  return q;
}

type Nights = Pick<StayQuoteRow, "propertyId" | "roomTypeId" | "arrivalDate" | "departureDate">;

/** Lets go of the nights that are kept for a quote; the caller counts them again. */
async function giveUpHold(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  quoteId: string,
): Promise<Nights | null> {
  const holdId = await quotesOf(deps, tx, orgId).heldBy(quoteId);
  if (!holdId) return null;
  const engine = engineOf(deps, tx, orgId);
  const hold = await engine.hold(holdId);
  await engine.releaseHold(holdId);
  return hold;
}

type ToHold = Nights &
  Pick<
    StayQuoteRow,
    "id" | "ratePlanId" | "adults" | "children" | "childAges" | "quote" | "language" | "guest"
  >;

async function holdNights(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  q: ToHold,
  until: string,
): Promise<string> {
  const nowIso = nowOf(deps);
  const holdId = await engineOf(deps, tx, orgId).createHold({
    propertyId: q.propertyId,
    roomTypeId: q.roomTypeId,
    ratePlanId: q.ratePlanId,
    arrivalDate: q.arrivalDate,
    departureDate: q.departureDate,
    adults: q.adults,
    children: q.children,
    childAges: q.childAges,
    quote: q.quote,
    promoCode: null,
    extras: [],
    locale: q.language,
    expiresAt: until,
    stayQuoteId: q.id,
    ...(q.guest
      ? {
          guest: {
            ...q.guest,
            email: q.guest.email ?? "",
            language: q.language,
            requests: null,
          },
        }
      : {}),
  });
  try {
    await takeNights(tx, orgId, q, nowIso, "quote");
  } catch (e) {
    if (e instanceof EngineError) throw new StayQuoteError("taken", e.message);
    throw e;
  }
  return holdId;
}

/** More time for the guest, with the nights kept free as before. */
export async function extendQuote(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  id: string,
  days: number,
): Promise<string> {
  const q = await openToChange(deps, tx, orgId, id);
  if (q.state === "withdrawn") throw new StayQuoteError("withdrawn", "It was taken back");
  const nowIso = nowOf(deps);
  const from = q.validUntil > nowIso ? q.validUntil : nowIso;
  const validUntil = goodUntil(from, days, q);
  if (Date.parse(validUntil) <= Date.parse(nowIso))
    throw new StayQuoteError("dates", "The day of arrival is over");
  const engine = engineOf(deps, tx, orgId);
  const holdId = await quotesOf(deps, tx, orgId).heldBy(id);
  const hold = holdId ? await engine.hold(holdId) : null;
  if (!(await nightsAreFree(tx, { ...q, stayQuoteId: id }, nowIso)))
    throw new StayQuoteError("taken", "Somebody else has the nights by now");
  if (hold && q.keepFree) await keepHold(deps, tx, orgId, hold, nowIso, validUntil);
  else if (q.keepFree) await holdNights(deps, tx, orgId, q, validUntil);
  await quotesOf(deps, tx, orgId).update(id, { validUntil, remindedAt: null });
  return validUntil;
}

export async function withdrawQuote(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<void> {
  await openToChange(deps, tx, orgId, id);
  const before = await giveUpHold(deps, tx, orgId, id);
  await quotesOf(deps, tx, orgId).update(id, { state: "withdrawn" });
  if (before) await recountNights(tx, orgId, before, nowOf(deps), "quote");
}

/** The guest said yes some other way: books it as quoted, without a payment. */
export async function bookQuote(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  id: string,
  o: { mail: boolean; by: string | null },
): Promise<string> {
  const q = await openToChange(deps, tx, orgId, id);
  if (!q.guest) throw new StayQuoteError("guest", "Say who it is for");
  const nowIso = nowOf(deps);
  const holdId = await holdForAnswer(deps, tx, orgId, q);
  const hold = holdId ? await engineOf(deps, tx, orgId).hold(holdId) : null;
  if (!hold) throw new StayQuoteError("taken", "Somebody else has the nights by now");
  return (await finalize(deps, tx, orgId, hold, null, nowIso, o)).bookingId;
}

// ---- what the guest does with it -------------------------------------------------------------------

/** The hold that an answer goes through, there for long enough to pay; null when the nights are gone. */
async function holdForAnswer(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  q: StayQuoteRow,
): Promise<string | null> {
  const nowIso = nowOf(deps);
  const until = new Date(Date.parse(nowIso) + CHECKOUT_MS).toISOString();
  const holdId = await quotesOf(deps, tx, orgId).heldBy(q.id);
  const hold = holdId ? await engineOf(deps, tx, orgId).hold(holdId) : null;
  if (hold) return (await keepHold(deps, tx, orgId, hold, nowIso, until)) ? hold.id : null;
  if (!(await nightsAreFree(tx, { ...q, stayQuoteId: q.id }, nowIso))) return null;
  return holdNights(deps, tx, orgId, q, until);
}

export type TakenQuote =
  | { standing: "open"; propertyId: string; holdId: string }
  | { standing: Exclude<StayQuoteStanding, "open"> };

/** "Book this stay": leads to the checkout, with the nights kept for as long as paying takes. */
export async function takeQuote(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<TakenQuote | null> {
  const quotes = quotesOf(deps, tx, orgId);
  if (!(await quotes.lock(id))) return null;
  const nowIso = nowOf(deps);
  const q = (await quotes.get(id, nowIso))!;
  const standing = quoteStanding(q, true, nowIso);
  if (standing !== "open") return { standing };
  const holdId = await holdForAnswer(deps, tx, orgId, q);
  return holdId ? { standing, propertyId: q.propertyId, holdId } : { standing: "gone" };
}

/** What the booking site asks for the same nights today; null when nobody could book them there. */
async function siteAsks(
  deps: Pick<StayQuoteDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  q: StayQuoteRow,
): Promise<number | null> {
  try {
    const nights = { nightsMinor: q.quote.roomMinor, extras: [], payNow: "nothing" as const };
    const d = await draftQuote(deps, tx, orgId, { ...q, ...nights, validDays: null }, q);
    return d.siteOn ? d.listMinor : null;
  } catch (e) {
    if (e instanceof StayQuoteError) return null;
    throw e;
  }
}

export interface OfferView {
  quote: StayQuoteRow;
  standing: StayQuoteStanding;
  /**
   * What the booking site asks for the nights at this moment. A price is crossed out only while
   * somebody could pay it: the one of the day the quote was written may be long gone.
   */
  listMinor: number | null;
  /** The listing as the booking site shows it, also when that is switched off. */
  place: StorefrontProperty | null;
}

export async function offerView(
  deps: Pick<StayQuoteDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<OfferView | null> {
  const nowIso = nowOf(deps);
  const quote = await quotesOf(deps, tx, orgId).get(id, nowIso);
  if (!quote) return null;
  const [place] = await engineOf(deps, tx, orgId).storefront({
    propertyId: quote.propertyId,
    evenIfOff: true,
  });
  const standing = quoteStanding(quote, quote.free, nowIso);
  return {
    quote,
    standing,
    listMinor: standing === "open" ? await siteAsks(deps, tx, orgId, quote) : null,
    place: place ?? null,
  };
}

/** A person's browser has opened the page. */
export async function offerOpened(
  deps: Pick<StayQuoteDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<void> {
  const quotes = quotesOf(deps, tx, orgId);
  const q = await quotes.get(id, nowOf(deps));
  if (q?.state === "open" && q.seenAt === null) await quotes.update(id, { seenAt: nowOf(deps) });
}

// ---- the mail ----------------------------------------------------------------------------------------

export async function quoteUrl(
  deps: Pick<StayQuoteDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<string | null> {
  const token = await quotesOf(deps, tx, orgId).token(id);
  return token ? `${baseUrl(deps.appUrl ?? "")}/offer/${token}` : null;
}

/** Why the guest is written to: the quote, other terms, or the one reminder. */
type QuoteMail = "offer" | "changed" | "reminder";

const queueQuoteMail = (
  deps: Pick<StayQuoteDeps, "clock">,
  tx: Tx,
  orgId: string,
  quoteId: string,
  what: QuoteMail,
): Promise<unknown> =>
  enqueueOutbox(
    tx,
    {
      type: "quote.send",
      orgId: orgId as Id,
      aggregate: { kind: "stay_quote", id: quoteId as Id },
      payload: { quoteId, what },
      occurredAt: nowOf(deps),
      dedupeKey: `quote.send:${quoteId}:${what}`,
    },
    { perTransaction: true },
  );

/** Sends the link to the guest. One who has it already is told that it has changed. */
export async function sendQuote(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<void> {
  const quotes = quotesOf(deps, tx, orgId);
  const nowIso = nowOf(deps);
  const q = await quotes.get(id, nowIso);
  if (!q) throw new StayQuoteError("not_found", "Quote not found");
  if (!q.guest?.email) throw new StayQuoteError("no_address", "There is no email address");
  const standing = quoteStanding(q, q.free, nowIso);
  if (standing !== "open")
    throw new StayQuoteError(standing === "gone" ? "taken" : standing, "Nothing to send any more");
  await queueQuoteMail(deps, tx, orgId, id, q.sentAt === null ? "offer" : "changed");
  await quotes.update(id, { sentAt: nowIso });
}

/** The host handed the link over by themselves: a message, a note, a phone call. */
export async function quoteHandedOver(
  deps: StayQuoteDeps,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<void> {
  const quotes = quotesOf(deps, tx, orgId);
  const q = await quotes.get(id, nowOf(deps));
  if (q && q.sentAt === null) await quotes.update(id, { sentAt: nowOf(deps) });
}

export interface StayQuoteJobDeps extends StayQuoteDeps {
  db: Db;
  log: Logger;
  mailer: Mailer;
}

/** Consumer of `quote.send`. What was taken back, answered or ended meanwhile is not sent any more. */
export async function deliverQuote(deps: StayQuoteJobDeps, event: DomainEvent): Promise<boolean> {
  const { quoteId, what } = event.payload as { quoteId: string; what: QuoteMail };
  const nowIso = nowOf(deps);
  const mail = await asSystem(deps.db, event.orgId, async (tx) => {
    const q = await quotesOf(deps, tx, event.orgId).get(quoteId, nowIso);
    const url = await quoteUrl(deps, tx, event.orgId, quoteId);
    return q?.guest?.email && url && quoteStanding(q, q.free, nowIso) === "open"
      ? { q, guest: q.guest, to: q.guest.email, url }
      : null;
  });
  if (!mail) {
    deps.log.info({ quoteId, what }, "quote.not_sent");
    return false;
  }
  const { q, guest, to, url } = mail;
  const language = guestLanguageOf(q.language);
  await deps.mailer.send({
    to,
    template: `quote_${what}`,
    locale: q.language,
    params: {
      name: guest.name,
      property: q.property,
      arrival: q.arrivalDate,
      departure: q.departureDate,
      total: guestMoney(language, q.quote.totalMinor, q.quote.currency),
      until: guestMoment(language, q.validUntil, q.timezone),
      ...(q.words && what !== "reminder" ? { words: q.words } : {}),
      ...(q.hold ? { kept: "yes" } : {}),
      url,
    },
    key: event.dedupeKey,
  });
  return true;
}

// ---- jobs ----------------------------------------------------------------------------------------------

/** Quotes nobody answered whose last day this is, where the listing is: the last chance to ask. */
export async function quotesOnTheirLastDay(
  deps: Pick<StayQuoteDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
): Promise<StayQuoteRow[]> {
  const nowIso = deps.clock.now().toString();
  return (
    await new DrizzleStayQuoteRepository(tx, orgId, deps.crypto).list(nowIso, { openOnly: true })
  ).filter(
    (q) =>
      quoteStanding(q, q.free, nowIso) === "open" &&
      dayIn(q.validUntil, q.timezone) === dayIn(nowIso, q.timezone),
  );
}

/** quotes.remind: one reminder in the last day, by day where the guest is going (spec 10 §10.5b). */
export async function remindOfQuotes(deps: StayQuoteJobDeps): Promise<number> {
  const nowIso = nowOf(deps);
  const before = new Date(Date.parse(nowIso) + DAY).toISOString();
  const ending = (
    await withoutTenant(deps.db, (tx) => quotesEndingSoon(tx, { nowIso, before }))
  ).filter((q) => daytime(deps.clock, q.timezone));
  const remind = ({ orgId, id }: (typeof ending)[number]) =>
    asSystem(deps.db, orgId, async (tx) => {
      const quotes = quotesOf(deps, tx, orgId);
      await quotes.lock(id);
      const q = await quotes.get(id, nowIso);
      if (!q?.guest?.email || !quoteReminderDue(q, nowIso)) return false;
      if (quoteStanding(q, q.free, nowIso) !== "open") return false;
      await quotes.update(id, { remindedAt: nowIso });
      await queueQuoteMail(deps, tx, orgId, id, "reminder");
      return true;
    });
  const sent = await oneByOne(ending, remind, ({ orgId, id }, err) => {
    deps.log.error({ orgId, quoteId: id, err }, "quotes.remind.failed");
  });
  return sent.filter(Boolean).length;
}

/** Whom a quote was for is kept for this long after it ended, for a guest who comes back to it. */
const KEPT_DAYS = 180;

export async function forgetOldQuotes(
  deps: Pick<StayQuoteJobDeps, "db" | "clock" | "log">,
): Promise<number> {
  const before = new Date(deps.clock.now().epochMilliseconds - KEPT_DAYS * DAY).toISOString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from stay_quote where guest_enc is not null and valid_until < ${before}`,
    ),
  );
  const gone = await eachOrg(
    deps.log,
    "retention.quotes",
    orgs.map((o) => o.id),
    (orgId) => asSystem(deps.db, orgId, (tx) => eraseOldQuoteGuests(tx, before)),
  );
  return gone.reduce((n, k) => n + k, 0);
}
