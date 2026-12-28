import {
  agreedTimes,
  channelKey,
  channelTitle,
  chosenOption,
  extraAmount,
  LocalDate,
  MAX_EXTRA_NIGHTS,
  offersFor,
  variablesIn,
  withTaxes,
  type AutopilotLanguage,
  type AutopilotOffers,
  type Clock,
  type Crypto,
  type Extra,
  type OfferChoice,
  type OfferMoment,
  type OfferPrice,
  type PaymentProvider,
  type StayOffer,
  type StayOfferSettings,
  type TemplateContext,
  type WhyClosed,
} from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzleStayExtraRepository,
  rawRows,
  sql,
  type OfferStayRow,
  type StayExtraRow,
  type Tx,
} from "@pms/db";
import { autopilotPhrases } from "./autopilot-phrases.js";
import { checkInFor, checkInLink } from "./check-in.js";
import { balanceLink } from "./payment-requests.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";
import { offersText } from "./stay-offer-text.js";

/**
 * What a guest could add to a stay right now (spec 10 §10.5a): worked out for the guest page,
 * for the autopilot's answer and for a message that offers it. Taking one is `upsells.ts`.
 */
export interface StayOfferDeps {
  clock: Clock;
  crypto: Crypto;
  /** Where the guest page lives; without it nothing can link there. */
  appUrl?: string;
  /** Which payment service there is; without one no message can carry a payment link. */
  payments?: Pick<PaymentProvider, "kind">;
}

export interface StayExtrasView {
  row: OfferStayRow;
  settings: StayOfferSettings;
  moment: OfferMoment;
  offers: StayOffer[];
  extras: StayExtraRow[];
}

/** Now on the property's own clock. */
export function momentIn(clock: Clock, timezone: string): OfferMoment {
  const local = clock.now().toZonedDateTimeISO(timezone);
  return {
    today: local.toPlainDate().toString(),
    now: local.toPlainTime().toString({ smallestUnit: "minute" }),
  };
}

/**
 * What the team may agree to: any hour that can be kept, whenever, whatever is switched on for
 * guests. The price still starts from the host's own.
 */
export function teamSettings(s: StayOfferSettings): StayOfferSettings {
  return {
    ...s,
    early: { ...s.early, mode: "instant", limit: "06:00", opensDays: 730 },
    late: { ...s.late, mode: "instant", limit: "21:00", opensDays: 730 },
    night: {
      ...s.night,
      mode: "instant",
      opensDays: 730,
      maxNights: Math.max(7, s.night.maxNights),
    },
  };
}

export const stayExtraRepo = (deps: Pick<StayOfferDeps, "crypto">, tx: Tx, orgId: string) =>
  new DrizzleStayExtraRepository(tx, orgId, deps.crypto);

/** A stay with what can be added to it right now, and what was. */
export async function stayExtras(
  deps: Pick<StayOfferDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  bookingId: string,
  who: "guest" | "team" = "guest",
): Promise<StayExtrasView | null> {
  const repo = stayExtraRepo(deps, tx, orgId);
  const [propertyId] = await propertyOf(tx, bookingId);
  if (!propertyId) return null;
  const own = await repo.settingsFor(propertyId);
  const settings = who === "team" ? teamSettings(own) : own;
  const [row] = await repo.stays([bookingId], settings.night.maxNights);
  if (!row) return null;
  const moment = momentIn(deps.clock, row.timezone);
  const extras = await repo.forBooking(bookingId);
  return {
    row,
    settings,
    moment,
    // a guest is not offered a second time for the same day; the team may agree on another
    offers: offersFor(
      row.stay,
      settings,
      moment,
      who === "guest" ? agreedTimes(extras, row.stay) : undefined,
    ),
    extras,
  };
}

/** A request nobody has answered, with what the calendar says about it now. */
export interface OpenRequest {
  order: StayExtraRow;
  /** A yes can still be kept. */
  possible: boolean;
  /** What is in the way, when something is. */
  why: WhyClosed | null;
  /** Other hours of that day which would do. */
  others: string[];
}

export async function openRequests(
  deps: Pick<StayOfferDeps, "clock" | "crypto">,
  tx: Tx,
  orgId: string,
  bookingId?: string,
): Promise<OpenRequest[]> {
  const repo = stayExtraRepo(deps, tx, orgId);
  const orders = bookingId
    ? (await repo.forBooking(bookingId)).filter((o) => o.state === "requested")
    : await repo.open();
  if (orders.length === 0) return [];
  const scope = await repo.scope();
  const rows = new Map(
    (await repo.stays([...new Set(orders.map((o) => o.bookingId))], MAX_EXTRA_NIGHTS)).map((r) => [
      r.bookingId,
      r,
    ]),
  );
  return orders.map((order): OpenRequest => {
    const row = rows.get(order.bookingId);
    if (!row) return { order, possible: false, why: null, others: [] };
    const moment = momentIn(deps.clock, row.timezone);
    if (order.kind === "extra")
      return { order, possible: extrasOpen({ row, moment }), why: null, others: [] };
    const offers = offersFor(
      row.stay,
      teamSettings(scope.own.get(row.propertyId) ?? scope.portfolio),
      moment,
    );
    const offer = offers.find((o) => o.kind === order.kind);
    return {
      order,
      possible: chosenOption(offers, wishOf(order)) !== null,
      why: offer?.state === "closed" ? offer.why : null,
      others:
        offer?.state === "open" && offer.kind !== "extra_night"
          ? offer.options.map((o) => o.time)
          : [],
    };
  });
}

/** What an order asked for, as the choice it was. */
export function wishOf(o: StayExtraRow): OfferChoice {
  return o.kind === "extra_night"
    ? { kind: "extra_night", side: o.side ?? "after", nights: o.quantity }
    : { kind: o.kind as "early_check_in" | "late_check_out", time: o.time ?? "" };
}

/** The listing a booking is for, as a list: empty when it has none yet. */
export async function propertyOf(tx: Tx, bookingId: string): Promise<string[]> {
  const rows = await rawRows<{ property_id: string }>(
    tx,
    sql`select property_id from booking where id = ${bookingId} and property_id is not null`,
  );
  return rows.map((r) => r.property_id);
}

/** The host's own extras are priced in the listing's currency, and are for a stay that goes on. */
export const extrasOpen = ({ row, moment }: Pick<StayExtrasView, "row" | "moment">): boolean =>
  row.stay.status !== "cancelled" &&
  !row.stay.left &&
  moment.today <= row.stay.departureDate &&
  row.stay.sellsIn === row.stay.currency;

/** What an extra costs this stay, taxes included. */
export const extraTotal = (
  extra: Pick<Extra, "priceMinor" | "per">,
  row: Pick<OfferStayRow, "nights" | "persons" | "stay">,
  quantity: number,
): OfferPrice => withTaxes(extraAmount(extra, row, quantity), row.stay.taxes);

/**
 * The guest's own page, by the one link a stay has. Not on Airbnb, which wants no link that
 * takes a guest elsewhere for something they pay for.
 */
export async function guestPage(
  deps: StayOfferDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  channel: string | null,
): Promise<string | null> {
  if (!deps.appUrl || onAirbnb(channel)) return null;
  const token = await new DrizzleBookingEngineRepository(tx, orgId, deps.crypto).stayToken(
    bookingId,
    deps.clock.now().toString(),
  );
  return token ? `${deps.appUrl}/guest?token=${token}` : null;
}
/** `null` is a direct booking, which `channelKey` does not know. */
export const onAirbnb = (channel: string | null): boolean =>
  channel !== null && channelKey(channel) === "airbnb";

/** The offers of a stay with how the guest takes them, for the autopilot. */
export async function autopilotOffers(
  deps: StayOfferDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<AutopilotOffers | null> {
  const view = await stayExtras(deps, tx, orgId, bookingId);
  if (!view) return null;
  const { channel, currency } = view.row.stay;
  return {
    list: view.offers,
    currency,
    times: { checkIn: view.row.stay.checkInTime, checkOut: view.row.stay.checkOutTime },
    page: await guestPage(deps, tx, orgId, bookingId, channel),
    paidOn: onAirbnb(channel) ? channelTitle(channel) : null,
  };
}

/**
 * A made-up guest of a listing, for "Try it" (spec 09 §9.11): soon enough for what is offered
 * to be open, with nobody next door. The link stands for the guest's own.
 */
export async function sampleStay(
  deps: StayOfferDeps,
  tx: Tx,
  orgId: string,
  i: { propertyId: string; timezone: string; moment: "before" | "during" },
): Promise<{ arrivalDate: string; departureDate: string; offers: AutopilotOffers | null }> {
  const repo = stayExtraRepo(deps, tx, orgId);
  const settings = await repo.settingsFor(i.propertyId);
  const moment = momentIn(deps.clock, i.timezone);
  const today = LocalDate.parse(moment.today);
  const near = (rule: { mode: string; opensDays: number }, most: number) =>
    rule.mode === "off" ? most : Math.min(most, Math.max(1, rule.opensDays));
  const arrival =
    i.moment === "before" ? today.plusDays(near(settings.early, 21)) : today.minusDays(1);
  const departure =
    i.moment === "before" ? arrival.plusDays(4) : today.plusDays(near(settings.late, 3));
  const [arrivalDate, departureDate] = [arrival.toString(), departure.toString()];
  const stay = await repo.sample(i.propertyId, arrivalDate, departureDate);
  return {
    arrivalDate,
    departureDate,
    offers: stay
      ? {
          list: offersFor({ ...stay, checkedIn: i.moment === "during" }, settings, moment),
          currency: stay.currency,
          times: { checkIn: stay.checkInTime, checkOut: stay.checkOutTime },
          page: deps.appUrl ? `${deps.appUrl}/guest` : null,
          paidOn: null,
        }
      : null,
  };
}

/**
 * `{{stay.offers}}`, `{{stay.page}}`, `{{stay.check_in}}` and `{{stay.pay}}` of a template, worked
 * out only for a text that uses them: the first reads the calendar, the next two open the guest's
 * link, the last one asks for what is open. Nothing to offer or to ask leaves the variable out, so
 * the message that was only about it is not sent.
 */
export async function stayVariables(
  deps: StayOfferDeps,
  tx: Tx,
  orgId: string,
  i: { body: string; bookingId: string; language: string | null; sample?: boolean },
): Promise<Pick<TemplateContext, "stay">> {
  const used = new Set(variablesIn(i.body));
  const stay: NonNullable<TemplateContext["stay"]> = {};
  if (used.has("stay.offers") || used.has("stay.page")) {
    const view = await stayExtras(deps, tx, orgId, i.bookingId);
    if (!view) return {};
    const page = await guestPage(deps, tx, orgId, i.bookingId, view.row.stay.channel);
    const offers = offersText(guestLanguageOf(i.language), view.offers, {
      currency: view.row.stay.currency,
      page,
    });
    if (offers) stay.offers = offers;
    if (page) stay.page = page;
  }
  if (used.has("stay.check_in")) {
    const checkIn = await checkInFor(deps, tx, orgId, i.bookingId);
    const link = checkIn && (await checkInLink(deps, tx, orgId, checkIn));
    if (link) stay.check_in = link;
  }
  if (used.has("stay.pay") && deps.payments) {
    const pay = { ...deps, payments: deps.payments };
    const link = await balanceLink(pay, tx, orgId, i.bookingId, i.sample);
    if (link) stay.pay = link;
  }
  return { stay };
}

/** The ready-made message about what a stay can add, as a template: a hello, the offers, the listing. */
export const offerMessage = (language: AutopilotLanguage): string =>
  `${autopilotPhrases(language).greeting("{{guest.first_name}}")}\n\n{{stay.offers}}\n\n{{property.name}}`;
