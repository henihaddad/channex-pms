"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import {
  fieldsToApply,
  listingImportPreview,
  Money,
  nameSimilarity,
  normaliseAmenities,
  type ImportNight,
  type ImportPreview,
  type ListingSnapshot,
  type LocalSnapshot,
} from "@pms/core";
import { DrizzleAriStore, DrizzleChannelRepository, DrizzlePropertyRepository } from "@pms/db";
import { queueAriPush } from "@pms/jobs";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import {
  IMPORT_HORIZON_DAYS,
  linkListing,
  listingThere,
  propertyFromListing,
  type ListingThere,
} from "@/server/airbnb";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";

const meta = (ctx: ActorCtx, op: string) => ({
  dedupeKey: `${op}:${ctx.requestId}`,
  requestId: ctx.requestId,
});

/** The Airbnb channel behind a connection, and the listings already mapped on any of its connections. */
async function airbnbChannel(ctx: ActorCtx, connectionId: string) {
  const ch = new DrizzleChannelRepository(ctx.tx, ctx.orgId);
  const all = await ch.listConnections();
  const conn = all.find((c) => c.id === connectionId);
  if (!conn || conn.adapterCode !== "AirBNB" || !conn.channexChannelId)
    throw new HttpProblem(404, "not_found", "Airbnb connection not found");
  const mapped = new Set<string>();
  for (const sib of all.filter((c) => c.channexChannelId === conn.channexChannelId))
    for (const m of await ch.listMappings(sib.id)) mapped.add(m.roomCode);
  return { channelId: conn.channexChannelId, mapped };
}

/** Airbnb's listing as the preview compares it, its prices in the smallest unit of their money. */
function snapshotOf({ details, calendar }: ListingThere): ListingSnapshot {
  const { currency } = calendar;
  return {
    title: details.title,
    ...(details.city ? { city: details.city } : {}),
    ...(details.countryCode ? { countryCode: details.countryCode } : {}),
    ...(details.bedrooms !== undefined ? { bedrooms: details.bedrooms } : {}),
    ...(details.capacity !== undefined ? { capacity: details.capacity } : {}),
    ...(details.summary ? { summary: details.summary } : {}),
    amenities: details.amenities,
    photos: details.photos,
    currency,
    nights: calendar.days.map((d) => ({
      date: d.date,
      available: d.available,
      priceMinor: d.price === null ? null : Money.fromUnits(d.price, currency).minor,
      ...(d.minNights !== undefined ? { minNights: d.minNights } : {}),
    })),
  };
}

/** The property as the preview compares it, or null when the import makes a new one. */
async function readLocal(
  ctx: ActorCtx,
  propertyId: string | null,
  today: string,
): Promise<{ local: LocalSnapshot | null; ratePlanId: string | null; title: string | null }> {
  if (!propertyId) return { local: null, ratePlanId: null, title: null };
  const s = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).importSnapshot(
    propertyId,
    today,
    IMPORT_HORIZON_DAYS,
  );
  if (!s) throw new HttpProblem(404, "not_found", "Property not found");
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const n = (v: unknown) => (typeof v === "number" ? v : undefined);
  const local: LocalSnapshot = {
    title: s.title,
    ...(s.address.city ? { city: s.address.city } : {}),
    ...(s.address.country ? { country: s.address.country } : {}),
    ...(n(s.content.bedrooms) !== undefined ? { bedrooms: n(s.content.bedrooms)! } : {}),
    ...(n(s.content.capacity) !== undefined ? { sleeps: n(s.content.capacity)! } : {}),
    ...(typeof s.content.summary === "string" ? { summary: s.content.summary } : {}),
    amenities: list(s.content.amenities),
    photos: list(s.content.photos),
    currency: s.currency,
    nights: s.nights.map((x): ImportNight => ({
      date: x.date,
      available: true,
      priceMinor: x.rate,
      ...(x.minStay !== null ? { minNights: x.minStay } : {}),
    })),
  };
  return { local, ratePlanId: s.ratePlanId, title: s.title };
}

export interface AirbnbImportView {
  connections: Array<{ id: string; channelId: string }>;
  connectionId: string | null;
  listings: Array<{ code: string; title: string; city?: string; matchId: string | null }>;
  listingId: string | null;
  properties: Array<{ id: string; title: string }>;
  /** The property the listing goes into, or null for a new property. */
  propertyId: string | null;
  preview: ImportPreview | null;
}

/**
 * Step 2 of the Airbnb import (spec 07 CH-5): which listings are not in OTAbridge yet, and for
 * the chosen one every field the import would write, compared with the property it goes into
 * (the closest by name, or the manager's choice, or a new one). Reads only; writes nothing.
 */
export const loadAirbnbImport = withPermission<
  [{ connectionId?: string; listingId?: string; propertyId?: string }],
  AirbnbImportView
>(
  "channel_account:manage",
  { scope: "organization", audit: false, stepUp: false },
  async (ctx, input) => {
    const c = await container();
    const ch = new DrizzleChannelRepository(ctx.tx, ctx.orgId);
    const seen = new Set<string>();
    const connections = (await ch.listConnections())
      .filter((x) => x.adapterCode === "AirBNB" && x.channexChannelId)
      .filter((x) => !seen.has(x.channexChannelId!) && seen.add(x.channexChannelId!))
      .map((x) => ({ id: x.id, channelId: x.channexChannelId! }));
    const properties = (await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list()).map((p) => ({
      id: p.id,
      title: p.title,
    }));
    const empty = { connections, listings: [], listingId: null, properties, propertyId: null };
    const conn = connections.find((x) => x.id === input.connectionId) ?? connections[0];
    if (!conn) return { ...empty, connectionId: null, preview: null };
    const { channelId, mapped } = await airbnbChannel(ctx, conn.id);
    const listings = (
      await c.provider.listChannelListings({ id: channelId }, meta(ctx, "airbnb.listings"))
    )
      .filter((l) => !mapped.has(l.id))
      .map((l) => {
        const best = properties
          .map((p) => ({ id: p.id, score: nameSimilarity(p.title, l.title) }))
          .sort((a, b) => b.score - a.score)[0];
        return {
          code: l.id,
          title: l.title,
          ...(l.city ? { city: l.city } : {}),
          matchId: best && best.score >= 0.5 ? best.id : null,
        };
      });
    const listing = listings.find((l) => l.code === input.listingId) ?? listings[0];
    if (!listing) return { ...empty, connectionId: conn.id, listings, preview: null };
    const propertyId =
      input.propertyId === "new"
        ? null
        : properties.some((p) => p.id === input.propertyId)
          ? input.propertyId!
          : listing.matchId;
    const there = await listingThere(ctx, channelId, listing.code, propertyId);
    const { local } = await readLocal(ctx, propertyId, there.today);
    return {
      connections,
      connectionId: conn.id,
      listings,
      listingId: listing.code,
      properties,
      propertyId,
      preview: listingImportPreview(snapshotOf(there), local),
    };
  },
);

export interface RunImportState {
  error?: string;
  propertyId?: string;
  written?: number;
  nights?: number;
}

/**
 * Step 3 (spec 07 CH-5): write exactly the ticked fields. Airbnb is read again, so what is
 * written is what Airbnb holds now; a field it does not report is never written. A new
 * property is created from the listing; an existing one keeps everything left unticked.
 * The listing is then mapped to the property's base plan, so it is never imported twice.
 */
export const runAirbnbImportAction = withPermission<[RunImportState, FormData], RunImportState>(
  "channel:create",
  {
    scope: "organization",
    subject: (_p, fd) => ({
      kind: "channel_connection",
      id: String(fd.get("connectionId")),
    }),
    auditInput: (_p, fd) => ({
      listingId: fd.get("listingId"),
      propertyId: fd.get("propertyId"),
      fields: fd.getAll("fields").map(String),
    }),
  },
  async (ctx, _prev, fd) => {
    const connectionId = String(fd.get("connectionId") ?? "");
    const listingId = String(fd.get("listingId") ?? "");
    const target = String(fd.get("propertyId") ?? "") || null;
    const { channelId, mapped } = await airbnbChannel(ctx, connectionId);
    if (mapped.has(listingId)) {
      const t = await getTranslations({ locale: ctx.locale, namespace: "properties" });
      return { error: t("airbnbImport.alreadyImported") };
    }
    const there = await listingThere(ctx, channelId, listingId, target);
    const snapshot = snapshotOf(there);
    const { local, ratePlanId, title } = await readLocal(ctx, target, there.today);
    const preview = listingImportPreview(snapshot, local);
    const apply = fieldsToApply(preview, new Set(fd.getAll("fields").map(String)));
    const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
    const content: Record<string, unknown> = { source: "airbnb", listingId };
    if (apply.has("summary")) content.summary = snapshot.summary;
    if (apply.has("photos")) content.photos = snapshot.photos;
    if (apply.has("amenities")) content.amenities = normaliseAmenities(snapshot.amenities);
    if (apply.has("sleeps")) content.capacity = snapshot.capacity;
    if (apply.has("bedrooms")) content.bedrooms = snapshot.bedrooms;
    const address: Record<string, string> = {};
    if (apply.has("city") && snapshot.city) address.city = snapshot.city;
    if (apply.has("country") && snapshot.countryCode) address.country = snapshot.countryCode;

    let propertyId = target;
    let planId = ratePlanId;
    let nights = 0;
    if (!propertyId) {
      // what is left unticked is not known here: without a price a night stays closed
      const days = there.calendar.days.map(({ minNights, ...d }) => ({
        ...d,
        price: apply.has("prices") ? d.price : null,
        ...(apply.has("minStay") && minNights !== undefined ? { minNights } : {}),
      }));
      const made = await propertyFromListing(
        ctx,
        { ...there, calendar: { ...there.calendar, days } },
        {
          title: snapshot.title,
          address,
          ...(apply.has("sleeps") && snapshot.capacity ? { sleeps: snapshot.capacity } : {}),
          settings: { content },
        },
      );
      propertyId = made.propertyId;
      planId = made.ratePlanId;
      nights = days.filter((d) => d.price).length;
    } else {
      if (apply.has("title") || Object.keys(address).length > 0)
        await repo.updateDetails(propertyId, {
          title: apply.has("title") ? snapshot.title : (title ?? snapshot.title),
          address,
        });
      await repo.setContent(propertyId, content);
    }

    // a place that is here already keeps its own calendar, but for the prices and stays ticked
    if (target && planId && (apply.has("prices") || apply.has("minStay"))) {
      const store = new DrizzleAriStore(ctx.tx);
      for (const n of snapshot.nights) {
        const values = {
          ...(apply.has("prices") && n.priceMinor !== null && n.priceMinor > 0
            ? { rate: n.priceMinor }
            : {}),
          ...(apply.has("minStay") && n.minNights !== undefined ? { minStay: n.minNights } : {}),
        };
        if (Object.keys(values).length === 0) continue;
        await store.setRate(propertyId, ctx.orgId, planId, n.date, values, "airbnb_import");
        nights++;
      }
      await queueAriPush(ctx.tx, ctx.orgId, propertyId, Date.now(), "airbnb_import");
    }

    // tied to the base plan, so it is not offered again
    await linkListing(ctx, channelId, listingId, { propertyId, ratePlanId: planId });
    revalidatePath("/properties");
    revalidatePath("/channels");
    return { propertyId, written: apply.size, nights };
  },
);
