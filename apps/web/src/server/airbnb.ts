import {
  DEFAULT_PRICING,
  Id,
  listingConflictMessage,
  listingConflicts,
  LocalDate,
  nameSimilarity,
  oursFromListing,
  zoneOfCountry,
  type ListingClaim,
  type PropertyInput,
  type RemoteListingCalendar,
  type RemoteListingDetails,
} from "@pms/core";
import {
  DrizzleChannelRepository,
  DrizzlePricingDefaultsRepository,
  DrizzlePropertyRepository,
} from "@pms/db";
import { calendarOfListing, fillCalendar } from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { newProperty } from "./new-property";
import { listingToday } from "./portfolio-day";

/**
 * Airbnb through Channex (spec 07 CH-5), shared by the console and the agent tools: the
 * accounts the host authorised, the listings on each, and the import that turns a listing into
 * a property linked to it. One Airbnb account is one provider channel; each property linked to
 * it is one connection carrying that channel's id.
 */

/** Nights read from Airbnb's calendar: the coming year. */
export const IMPORT_HORIZON_DAYS = 365;

const meta = (ctx: ActorCtx, op: string) => ({
  dedupeKey: `${op}:${ctx.requestId}`,
  requestId: ctx.requestId,
});

export interface AirbnbAccount {
  /** A connection on the account, the handle the tools and the console pass around. */
  connectionId: string;
  channelId: string;
}

/** The Airbnb accounts the host authorised: one entry per provider channel. */
export async function airbnbAccounts(ctx: ActorCtx): Promise<AirbnbAccount[]> {
  const seen = new Set<string>();
  return (await new DrizzleChannelRepository(ctx.tx, ctx.orgId).listConnections())
    .filter((c) => c.adapterCode === "AirBNB" && c.settings.managedIn === "channex")
    .filter(
      (c) => c.channexChannelId && !seen.has(c.channexChannelId) && seen.add(c.channexChannelId),
    )
    .map((c) => ({ connectionId: c.id, channelId: c.channexChannelId! }));
}

/** The account behind a connection, or the only one when none is named. */
export async function airbnbAccount(ctx: ActorCtx, connectionId?: string): Promise<AirbnbAccount> {
  const ch = new DrizzleChannelRepository(ctx.tx, ctx.orgId);
  if (connectionId) {
    const conn = await ch.getConnection(connectionId);
    if (!conn || conn.adapterCode !== "AirBNB" || !conn.channexChannelId)
      throw new HttpProblem(404, "not_found", "Airbnb connection not found");
    return { connectionId: conn.id, channelId: conn.channexChannelId };
  }
  const all = await airbnbAccounts(ctx);
  if (all.length === 0)
    throw new HttpProblem(
      409,
      "airbnb_not_connected",
      "No Airbnb account is connected yet",
      "Connect one first (the connect_airbnb tool gives the link)",
    );
  if (all.length > 1)
    throw new HttpProblem(
      409,
      "airbnb_account_ambiguous",
      "Several Airbnb accounts are connected",
      "Name one with connectionId (list_airbnb_listings shows them)",
    );
  return all[0]!;
}

export interface AirbnbListingView {
  listingId: string;
  title: string;
  city?: string;
  type?: string;
  /** Who holds the listing here, the live link first; empty when it is not linked. */
  linkedTo: Array<{ propertyId: string; property: string; connectionId: string; state: string }>;
  /** The property whose name is closest, as the import would match it; null when none is close. */
  suggestedProperty: { propertyId: string; property: string; confidence: number } | null;
}

/** Every listing on the account, linked or not, as Airbnb reports it now. */
export async function airbnbListings(
  ctx: ActorCtx,
  account: AirbnbAccount,
): Promise<AirbnbListingView[]> {
  const c = await container();
  // docs: channel-api-examples/airbnb (4. Discover the listings), through the provider port
  const listings = await c.provider.listChannelListings(
    { id: account.channelId },
    meta(ctx, "airbnb.listings"),
  );
  const claims = await new DrizzleChannelRepository(ctx.tx, ctx.orgId).listingClaims(
    account.channelId,
  );
  const properties = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list();
  return listings.map((l) => {
    const best = properties
      .map((p) => ({
        propertyId: p.id,
        property: p.title,
        confidence: nameSimilarity(p.title, l.title),
      }))
      .sort((a, b) => b.confidence - a.confidence)[0];
    return {
      listingId: l.id,
      title: l.title,
      ...(l.city ? { city: l.city } : {}),
      ...(l.type ? { type: l.type } : {}),
      linkedTo: claims
        .filter((x) => x.listingId === l.id)
        .map((x) => ({
          propertyId: x.propertyId,
          property: x.propertyTitle,
          connectionId: x.connectionId,
          state: x.state,
        })),
      suggestedProperty:
        best && best.confidence >= 0.5
          ? { ...best, confidence: Math.round(best.confidence * 100) / 100 }
          : null,
    };
  });
}

export interface ImportedListing {
  listingId: string;
  propertyId: string;
  connectionId: string;
  /** True when the import made the property; false when it linked an existing one. */
  createdProperty: boolean;
  /** Nights that came with the price they have on Airbnb. */
  nights: number;
}

const isCurrency = (code: string | undefined): code is string => /^[A-Z]{3}$/.test(code ?? "");

/** A listing as Airbnb has it now. */
export interface ListingThere {
  /** The day it is at the place, which its calendar begins with. */
  today: string;
  details: RemoteListingDetails;
  /** The coming year. */
  calendar: RemoteListingCalendar;
}

/** The listing, and its calendar from today: by the clock of the property that is to hold it, if there is one. */
export async function listingThere(
  ctx: ActorCtx,
  channelId: string,
  listingId: string,
  propertyId: string | null,
): Promise<ListingThere> {
  const c = await container();
  const details = await c.provider.getChannelListingDetails(
    { id: channelId },
    listingId,
    meta(ctx, `airbnb.listing:${listingId}`),
  );
  const today = propertyId
    ? await listingToday(ctx, propertyId)
    : c.clock.today(zoneOfCountry(details.countryCode)).toString();
  const calendar = await c.provider.getChannelListingCalendar(
    { id: channelId },
    listingId,
    { from: today, to: LocalDate.parse(today).plusDays(IMPORT_HORIZON_DAYS).toString() },
    meta(ctx, `airbnb.calendar:${listingId}`),
  );
  const currency = [calendar.currency, details.pricing?.currency].find(isCurrency);
  if (currency) return { today, details, calendar: { ...calendar, currency } };
  // figures in a money nobody named are no prices
  const days = calendar.days.map((d) => ({ ...d, price: null }));
  return { today, details, calendar: { currency: "EUR", days } };
}

/**
 * A property made from a listing, with the calendar it has there: the same prices, stays and
 * closed nights (spec 05 §5.3a). Nothing is made up, so a night without a price stays closed.
 */
export async function propertyFromListing(
  ctx: ActorCtx,
  { details, calendar }: ListingThere,
  as: Pick<PropertyInput, "title" | "address" | "sleeps" | "settings">,
): Promise<{ propertyId: string; ratePlanId: string }> {
  const made = await newProperty(
    ctx,
    {
      ...as,
      kind: "single_unit",
      currency: calendar.currency,
      timezone: zoneOfCountry(details.countryCode),
      ratePlans: [{ title: "Standard", baseRateMinor: 0 }],
    },
    { horizonDays: 0 },
  );
  const ids = { roomTypeId: made.roomTypes[0]!.id, ratePlanId: made.ratePlans[0]!.id };
  const propertyId = made.property.id;
  const nowMs = (await container()).clock.now().epochMilliseconds;
  const nights = calendarOfListing(calendar, details.limits, ids);
  await fillCalendar(ctx.tx, ctx.orgId, propertyId, nowMs, nights);
  return { propertyId, ratePlanId: ids.ratePlanId };
}

/** Tie a listing to the rate it is sold at: a connection on the account, ready to be activated. */
export async function linkListing(
  ctx: ActorCtx,
  channelId: string,
  listingId: string,
  at: { propertyId: string; ratePlanId: string | null },
): Promise<string> {
  const ch = new DrizzleChannelRepository(ctx.tx, ctx.orgId);
  const id = Id.next();
  await ch.insertConnection({
    id,
    propertyId: at.propertyId,
    adapterCode: "AirBNB",
    settings: { managedIn: "channex" },
  });
  await ch.updateConnection(id, { channexChannelId: channelId });
  if (at.ratePlanId) {
    await ch.replaceMappings(
      id,
      [{ ratePlanId: at.ratePlanId, roomCode: listingId, rateCode: listingId }],
      () => Id.next(),
    );
    await ch.updateConnection(id, { state: "mapped", readiness: { ready: true, issues: [] } });
  }
  return id;
}

/**
 * Match-or-create (CH-5): link one listing to a property. With no property named, one is built
 * from the listing itself: title, place, capacity, photos and description as Airbnb reports
 * them, a Standard plan with the calendar the listing has (prices, stays and closed nights), and
 * the host's fees and discounts, so a guest who books directly pays what the listing asks.
 * Airbnb does not say whether a closed night is a guest's or the host's: its reservations come
 * when the connection is activated, and the nights they take are told apart then. A listing
 * another property already links is refused by name. The connection ends `mapped`; activation is
 * a separate step (a new property is first created on the channel manager by the worker).
 */
export async function importAirbnbListing(
  ctx: ActorCtx,
  account: AirbnbAccount,
  input: { listingId: string; title?: string; propertyId: string | null },
  claims?: ListingClaim[],
): Promise<ImportedListing> {
  const { listingId } = input;
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const held =
    claims ??
    (await new DrizzleChannelRepository(ctx.tx, ctx.orgId).listingClaims(account.channelId));
  const taken = listingConflicts([listingId], held, "", "save");
  if (taken.length > 0)
    throw new HttpProblem(409, "listing_already_linked", listingConflictMessage(taken));
  if (input.propertyId && !(await repo.get(input.propertyId)))
    throw new HttpProblem(404, "not_found", "Property not found", "Check propertyId");

  let { propertyId } = input;
  let nights = 0;
  if (!propertyId) {
    const there = await listingThere(ctx, account.channelId, listingId, null);
    const { details, calendar } = there;
    const made = await propertyFromListing(ctx, there, {
      title: details.title || input.title || `Airbnb ${listingId}`,
      address: {
        ...(details.city ? { city: details.city } : {}),
        ...(details.countryCode ? { country: details.countryCode } : {}),
      },
      ...(details.capacity ? { sleeps: details.capacity } : {}),
      settings: {
        content: {
          source: "airbnb",
          listingId,
          summary: details.summary ?? "",
          photos: details.photos,
          amenities: details.amenities,
          capacity: details.capacity ?? null,
          bedrooms: details.bedrooms ?? null,
        },
      },
    });
    propertyId = made.propertyId;
    nights = calendar.days.filter((d) => d.price).length;
    if (details.pricing?.currency === calendar.currency)
      await new DrizzlePricingDefaultsRepository(ctx.tx).save(propertyId, {
        ...DEFAULT_PRICING,
        ...oursFromListing(details.pricing),
      });
  }
  const detail = await repo.get(propertyId);
  const plan = detail?.ratePlans.find((p) => !p.parentRatePlanId) ?? detail?.ratePlans[0];
  const id = await linkListing(ctx, account.channelId, listingId, {
    propertyId,
    ratePlanId: plan?.id ?? null,
  });
  held.push({
    listingId,
    connectionId: id,
    propertyId,
    propertyTitle: detail?.property.title ?? "",
    state: plan ? "mapped" : "draft",
  });
  return {
    listingId,
    propertyId,
    connectionId: id,
    createdProperty: !input.propertyId,
    nights,
  };
}
