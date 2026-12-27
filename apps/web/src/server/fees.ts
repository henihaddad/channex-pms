import {
  parsePricingDefaults,
  parseStayFees,
  stayFeeProblem,
  type ListingPricing,
  type OtaChannel,
} from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzleChannelMarkupRepository,
  DrizzlePricingDefaultsRepository,
  DrizzleStayChargesRepository,
  type ListingLink,
  type PlaceCharges,
} from "@pms/db";
import { askListingFees, listingPricing } from "@pms/jobs";
import type {
  ChannelAdds,
  ChargesChange,
  FeePlace,
  FeesOverview,
  OnAirbnb,
  SaveAnswer,
} from "@/components/fees/types";
import { container } from "./container";
import { forbidden, HttpProblem, notFound } from "./errors";
import { channelAdds, tellMarkups } from "./markups";
import { portfolioToday } from "./portfolio-day";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * What a direct stay costs on top of its nights (spec 10 §10.2b), for the owner-operator and the
 * revenue manager (spec 02): every place on one page, one save for one or many of them, and the
 * same fees on Airbnb for the places that ask for it.
 */

const repoOf = (ctx: Pick<ActorCtx, "tx" | "orgId">) =>
  new DrizzleStayChargesRepository(ctx.tx, ctx.orgId);

const placeOf = (p: PlaceCharges, links: readonly ListingLink[], adds: ChannelAdds[]): FeePlace => {
  const mine = links.filter((l) => l.propertyId === p.propertyId);
  const link = mine.find((l) => l.active) ?? mine[0];
  return {
    propertyId: p.propertyId,
    name: p.title,
    city: p.city,
    photoUrl: p.photoUrl,
    currency: p.currency,
    fees: p.pricing.fees,
    discounts: p.pricing.discounts,
    taxes: p.taxes,
    nightMinor: p.nightMinor,
    maxGuests: p.maxGuests,
    airbnb: link
      ? {
          active: link.active,
          follows: link.follows && { state: link.follows.state, error: link.follows.error },
        }
      : null,
    adds,
  };
};

export async function feesOverview(ctx: ActorCtx, propertyIds?: string[]): Promise<FeesOverview> {
  const today = await portfolioToday(ctx);
  const places = await repoOf(ctx).places(today, propertyIds);
  const links = await repoOf(ctx).links(propertyIds);
  const adds = await channelAdds(ctx, today, places);
  const may = await rightsOf(ctx);
  return {
    places: places.map((p) => placeOf(p, links, adds(p.propertyId))),
    today,
    can: {
      change: may("yield_rule:update"),
      taxes: may("tax:manage"),
      airbnb: may("channel:update_settings"),
    },
  };
}

/** Save one or many places; the answer carries what they had, so a save can be taken back. */
export async function saveCharges(
  ctx: ActorCtx,
  changes: readonly ChargesChange[],
): Promise<SaveAnswer> {
  const may = await rightsOf(ctx);
  if (changes.some((c) => c.taxes) && !may("tax:manage"))
    throw forbidden("tax:manage", "no grant for taxes");
  if (changes.some((c) => c.airbnb !== undefined) && !may("channel:update_settings"))
    throw forbidden("channel:update_settings", "no grant for channel settings");
  if (changes.some((c) => c.fees && !readable(c.fees))) return { ok: false };
  const ids = [...new Set(changes.map((c) => c.propertyId))];
  const places = await repoOf(ctx).places(await portfolioToday(ctx), ids);
  if (places.length !== ids.length) throw notFound();
  const links = await repoOf(ctx).links(ids);
  const channels = await new DrizzleChannelMarkupRepository(ctx.tx, ctx.orgId).links(ids);
  const c = await container();
  const defaults = new DrizzlePricingDefaultsRepository(ctx.tx);
  const engine = new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto);
  const before: ChargesChange[] = [];
  let toAirbnb = 0;
  const told = new Set<OtaChannel>();
  for (const change of changes) {
    const { propertyId, fees, discounts, taxes, airbnb, markupBps, tell } = change;
    const had = places.find((p) => p.propertyId === propertyId)!;
    const mine = links.filter((l) => l.propertyId === propertyId);
    const following = mine.some((l) => l.follows !== null);
    before.push({
      propertyId,
      ...(fees && { fees: had.pricing.fees }),
      ...(discounts && { discounts: had.pricing.discounts }),
      ...(taxes && { taxes: had.taxes }),
      ...(airbnb !== undefined && { airbnb: following }),
      ...(markupBps && { markupBps: had.pricing.markupBps }),
    });
    if (fees || discounts || markupBps)
      await defaults.save(propertyId, {
        ...had.pricing,
        ...(fees && { fees }),
        ...(discounts && { discounts }),
        ...(markupBps && { markupBps }),
      });
    if (markupBps || tell)
      for (const channel of await tellMarkups(
        ctx,
        channels.filter((l) => l.propertyId === propertyId),
        had.pricing.markupBps,
        markupBps ?? had.pricing.markupBps,
        tell ?? [],
      ))
        told.add(channel);
    if (taxes) await engine.saveSettings(propertyId, { taxes });
    if (airbnb === false) await repoOf(ctx).leave(mine.map((l) => l.connectionId));
    // a place that follows is sent again with every change of what Airbnb is told
    else if (airbnb === true || (following && (fees ?? discounts)))
      toAirbnb += await askListingFees(c, ctx.tx, ctx.orgId, mine, ctx.userId);
  }
  return { ok: true, places: ids.length, toAirbnb, told: [...told], before };
}

/** Every fee is one we can charge: a row the engine would drop is refused, not lost. */
const readable = (fees: NonNullable<ChargesChange["fees"]>): boolean =>
  fees.every((f) => stayFeeProblem(f) === null) && parseStayFees(fees).length === fees.length;

/** The connection to ask Airbnb about, read before the call that leaves the transaction. */
export async function airbnbLink(
  ctx: ActorCtx,
  propertyId: string,
): Promise<{ channelId: string; listingId: string }> {
  const [link] = (await repoOf(ctx).links([propertyId])).filter((l) => l.active);
  if (!link) throw new HttpProblem(409, "not_on_airbnb", "This place has no active Airbnb listing");
  return { channelId: link.channelId, listingId: link.listingIds[0]! };
}

export async function readAirbnb(at: { channelId: string; listingId: string }): Promise<OnAirbnb> {
  const c = await container();
  const key = `listing.pricing:${at.listingId}:${String(c.clock.now().epochMilliseconds)}`;
  let listing: ListingPricing | null = null;
  try {
    listing = await listingPricing(c.provider, at.channelId, at.listingId, {
      dedupeKey: key,
      requestId: key,
    });
  } catch (e) {
    c.log.warn({ err: e, listingId: at.listingId }, "listing.pricing.unreadable");
  }
  return listing ? { ok: true, listing } : { ok: false };
}

/** How suggested prices are rounded, with everything else about the prices kept as it was. */
export async function savePricingRules(
  ctx: Pick<ActorCtx, "tx">,
  propertyId: string,
  next: { rounding: unknown },
): Promise<void> {
  const repo = new DrizzlePricingDefaultsRepository(ctx.tx);
  await repo.save(propertyId, parsePricingDefaults({ ...(await repo.get(propertyId)), ...next }));
}
