import {
  createProperty,
  Id,
  webhookCredentials,
  type Id as IdT,
  type PropertyInput,
} from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzleGuideRepository,
  DrizzlePropertyRepository,
  sql,
  type Tx,
} from "@pms/db";
import { planAround } from "@pms/jobs";
import type { WebContainer } from "../container";
import { askGuests } from "./asked";
import { seedMessagingLibrary, seedThreads } from "./conversations";
import { ARRIVAL, GUIDE, LISTINGS, type ShowcaseListing } from "./data";
import { seedDoors } from "./doors";
import { moneyOfGuests, seedTerms, writeBooks } from "./guest-money";
import { seedStays } from "./history";
import { seedKnown } from "./known";
import { seedOperations } from "./operations";
import { seedExpenses, seedOwners, seedStatements } from "./owners";
import { seedPrices } from "./prices";
import { seedReviews } from "./reviews";
import { lettersAreOut } from "./settled";
import { showcaseRate, type PlacedProperty } from "./stays";
import { seedTeam } from "./team";

/**
 * A lived-in portfolio: the places first, then the people. The places and what the host does by hand
 * go through the paths production uses; thirteen months of stays are written at once, the rows being
 * those the booking feed would have left (`takeInNew`). Deterministic: the same organization and day
 * give the same portfolio.
 */

const photoUrls = (l: ShowcaseListing, origin: string) =>
  l.photos.map((p) => `${origin}/api/v1/sample/photos/${p}.svg`);

/** Step one: the ten places, priced by season and weekday, with their guides and booking pages. */
export async function seedPlaces(
  c: WebContainer,
  tx: Tx,
  input: { orgId: string; userId: string; origin: string },
): Promise<Array<{ key: string; id: string }>> {
  const { orgId, userId, origin } = input;
  const out: Array<{ key: string; id: string }> = [];
  const today = c.clock.today("Europe/Lisbon");
  const repo = new DrizzlePropertyRepository(tx, orgId);
  for (const l of LISTINGS) {
    const spec: PropertyInput = {
      title: l.title,
      kind: l.kind,
      currency: "EUR",
      timezone: "Europe/Lisbon",
      address: { street: l.street, postcode: l.postcode, city: l.city, country: "PT" },
      sleeps: l.sleeps,
      settings: {
        content: {
          photos: photoUrls(l, origin),
          description: l.description,
          amenities: l.amenities,
        },
      },
      ...(l.roomTypes
        ? {
            roomTypes: l.roomTypes.map((r) => ({
              title: r.title,
              countOfRooms: r.countOfRooms,
              occAdults: r.occAdults,
              occChildren: 0,
              unitNames: r.unitNames,
            })),
            ratePlans: l.roomTypes.map((r) => ({
              title: "Standard",
              roomTypeTitle: r.title,
              baseRateMinor: r.baseMinor,
            })),
          }
        : { ratePlans: [{ title: "Standard", baseRateMinor: l.baseMinor, minStay: 2 }] }),
    };
    const made = await createProperty(
      {
        repo,
        clock: c.clock,
        orgId: orgId as IdT,
        webhookCredentials: () => webhookCredentials(c.crypto),
      },
      spec,
    );
    if (!made.ok) throw made.error;
    const id = made.value.property.id;
    out.push({ key: l.key, id });
    await repo.saveProvisioning(id, { step: "group", refs: {}, attempts: 0, lastError: null });
    await repo.setPolicy(id, { checkInTime: "16:00", checkOutTime: "11:00" }, () => Id.next());
    for (const plan of made.value.ratePlans) {
      const base =
        l.roomTypes?.find(
          (r) => r.title === made.value.roomTypes.find((t) => t.id === plan.roomTypeId)?.title,
        )?.baseMinor ?? l.baseMinor;
      const rates = Object.fromEntries(
        Array.from({ length: 540 }, (_, i) => {
          const date = today.plusDays(i).toString();
          return [date, showcaseRate(base, date)];
        }),
      );
      await tx.execute(
        sql`update rate_day set values = jsonb_set(values, '{rate}', to_jsonb((${JSON.stringify(rates)}::jsonb ->> date::text)::int)) where rate_plan_id = ${plan.id} and ${JSON.stringify(rates)}::jsonb ? date::text`,
      );
    }
    await new DrizzleBookingEngineRepository(tx, orgId, c.crypto).saveSettings(id, {
      enabled: true,
      description: l.description,
      lat: l.lat,
      lng: l.lng,
      attributes: l.amenities.map((a) => a.toLowerCase()),
    });
    if (!["foz", "sintra"].includes(l.key))
      await new DrizzleGuideRepository(tx, orgId).save(
        id,
        "en",
        {
          sections: Object.entries<(typeof GUIDE)[string]>({
            arrival: { body: ARRIVAL[l.key]! },
            ...GUIDE,
          })
            .filter(([kind]) => l.key !== "chiado" || kind !== "parking")
            .map(([kind, v]) => ({
              kind: kind as never,
              body: v.body,
              fields: v.fields ?? {},
            })),
          published: true,
        },
        userId,
      );
  }
  return out;
}

export async function loadPlaces(tx: Tx, orgId: string): Promise<PlacedProperty[]> {
  const repo = new DrizzlePropertyRepository(tx, orgId);
  const rows = await repo.list();
  const out: PlacedProperty[] = [];
  for (const l of LISTINGS) {
    const row = rows.find((r) => r.title === l.title);
    if (!row) continue;
    const detail = (await repo.get(row.id))!;
    out.push({
      ...{ key: l.key, listing: l, id: row.id, remote: row.channexPropertyId },
      roomTypes: detail.roomTypes.map((rt) => ({
        ...{ id: rt.id, title: rt.title, sleeps: rt.occAdults },
        planId: detail.ratePlans.find((p) => p.roomTypeId === rt.id)!.id,
        baseMinor: l.roomTypes?.find((r) => r.title === rt.title)?.baseMinor ?? l.baseMinor,
        units: detail.units.filter((u) => u.roomTypeId === rt.id).map((u) => u.id),
      })),
    });
  }
  return out;
}

/** Step two: thirteen months of stays, the conversations, reviews, owners, crews and issues. */
export async function seedPeople(
  c: WebContainer,
  tx: Tx,
  input: { orgId: string; userId: string; pastDays: number; futureDays: number },
): Promise<{ bookings: number; threads: number; reviews: number }> {
  const { orgId, userId } = input;
  const places = await loadPlaces(tx, orgId);
  const today = c.clock.today("Europe/Lisbon");
  const nowMs = c.clock.now().epochMilliseconds;
  const business = { ...input, today, nowMs, team: await seedTeam(tx, { orgId, userId, today }) };
  const houses = await seedTerms(c, tx, orgId, places);
  const synced = new Date(nowMs - 4 * 60_000).toISOString();
  const stays = await seedStays(c, tx, places, { ...business, syncedAt: synced });
  const live = stays.filter((s) => s.cancelled === null);
  await writeBooks(c, tx, moneyOfGuests(stays, houses, business));
  const threads = await seedThreads(c, tx, places, live, business);
  const reviews = await seedReviews(c, tx, places, live, business);
  await askGuests(c, tx, business, stays);
  await lettersAreOut(tx, orgId);
  await asHost(tx, userId);
  await seedKnown(c, tx, stays, business);
  await seedOwners(c, tx, places, business);
  await seedOperations(c, tx, places, business);
  await seedExpenses(tx, places, business);
  await seedStatements(c, tx, places, business);
  await seedPrices(c, tx, places, live, business);
  await seedDoors(tx, c, orgId, places, live, today);
  await seedMessagingLibrary(c, tx, business);
  // the guest house has a front desk, the homes have none
  await tx.execute(
    sql`update property set kind = 'hotel' where org_id = ${orgId} and kind = 'multi_unit'`,
  );
  // the cleans last: they go by the habits of each place, and to whoever cleans there regularly
  await planAround(
    tx,
    c.clock,
    orgId,
    places.map((p) => p.id),
  );
  return { bookings: stays.length, threads, reviews };
}

/** From here on the host does it: a clean asked for, a code typed in, a repair given to somebody. */
export const asHost = (tx: Tx, userId: string): Promise<unknown> =>
  tx.execute(
    sql`select set_config('app.actor_type', 'user', true), set_config('app.actor_id', ${userId}, true)`,
  );
