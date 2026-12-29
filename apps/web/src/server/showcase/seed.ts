import {
  checklistItems,
  createProperty,
  credentialWindow,
  guestCode,
  Id,
  ingestProperty,
  LocalDate,
  localToInstant,
  READY_MADE,
  webhookCredentials,
  type AgreementTerms,
  type Id as IdT,
  type PropertyInput,
} from "@pms/core";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAccessRepository,
  DrizzleBookingEngineRepository,
  DrizzleChannelRepository,
  DrizzleGuideRepository,
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  isoAt,
  rawRows,
  schema,
  sql,
  withTenant,
  type Tx,
} from "@pms/db";
import { withIdMap, type FakeProvider } from "@pms/connectivity";
import { planAccess } from "@pms/jobs";
import { getTranslations } from "next-intl/server";
import { identity } from "../auth-flows";
import type { WebContainer } from "../container";
import {
  ARRIVAL,
  DOORS,
  GUESTS,
  GUIDE,
  LISTINGS,
  REVIEWS,
  STORY,
  THREADS,
  type ShowcaseListing,
  type When,
} from "./data";

/**
 * A lived-in portfolio, in two steps with a provisioning run between them: the places, then the
 * people. Everything goes through the paths production uses (createProperty, the booking feed,
 * thread and review mirroring), so what the screens show is what the product does with real data.
 * Deterministic: the same organization and day give the same portfolio.
 */
type Rng = () => number;
const rng = (seed: number): Rng => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

/** Per-mille price factor by month and by weekday (Monday first). */
const SEASON = [720, 760, 880, 1000, 1080, 1220, 1380, 1440, 1160, 1000, 780, 860];
const WEEKDAY = [940, 920, 930, 960, 1140, 1180, 980];

export function showcaseRate(baseMinor: number, date: string): number {
  const d = LocalDate.parse(date);
  const raw = (baseMinor * SEASON[d.month - 1]! * WEEKDAY[d.dayOfWeek - 1]!) / 1_000_000;
  return Math.round(raw / 100) * 100;
}

const photoUrls = (l: ShowcaseListing, origin: string) =>
  l.photos.map((p) => `${origin}/api/v1/test/showcase/photo/${p}.svg`);

/** Step one: the ten places, priced by season and weekday, with their guides and booking pages. */
export async function seedPlaces(
  c: WebContainer,
  input: { orgId: string; userId: string; origin: string },
): Promise<Array<{ key: string; id: string }>> {
  const { orgId, userId, origin } = input;
  const out: Array<{ key: string; id: string }> = [];
  const today = c.clock.today("Europe/Lisbon");
  for (const l of LISTINGS)
    await asSystem(c.db.db, orgId, async (tx) => {
      const repo = new DrizzlePropertyRepository(tx, orgId);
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
    });
  return out;
}

export interface PlacedProperty {
  key: string;
  listing: ShowcaseListing;
  id: string;
  remote: string;
  idMap: Awaited<ReturnType<DrizzlePropertyRepository["idMap"]>>;
  roomTypes: Array<{
    id: string;
    remote: string;
    planRemote: string;
    title: string;
    sleeps: number;
    baseMinor: number;
    units: string[];
  }>;
}

const OTA_NAME = { AirBNB: "AirBNB", BookingCom: "Booking.com", VRBO: "Vrbo" } as const;
/** What they keep of a host whose calendar comes from connected software, at the end of 2026. */
const COMMISSION_BPS = { AirBNB: 1550, BookingCom: 1500, VRBO: 1200 } as const;

export async function loadPlaces(c: WebContainer, orgId: string): Promise<PlacedProperty[]> {
  return asSystem(c.db.db, orgId, async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, orgId);
    const rows = await repo.list();
    const out: PlacedProperty[] = [];
    for (const l of LISTINGS) {
      const row = rows.find((r) => r.title === l.title);
      if (!row?.channexPropertyId) continue;
      const detail = (await repo.get(row.id))!;
      out.push({
        key: l.key,
        listing: l,
        id: row.id,
        remote: row.channexPropertyId,
        idMap: await repo.idMap(row.id),
        roomTypes: detail.roomTypes.map((rt) => {
          const spec = l.roomTypes?.find((r) => r.title === rt.title);
          return {
            id: rt.id,
            remote: rt.channexRoomTypeId!,
            planRemote: detail.ratePlans.find((p) => p.roomTypeId === rt.id)!.channexRatePlanId!,
            title: rt.title,
            sleeps: rt.occAdults,
            baseMinor: spec?.baseMinor ?? l.baseMinor,
            units: detail.units.filter((u) => u.roomTypeId === rt.id).map((u) => u.id),
          };
        }),
      });
    }
    return out;
  });
}

const STAY_LENGTHS = [1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 5, 5, 7, 7, 10];

/** Chance (0–1) that a free night at `ahead` days from today already has a booking. */
function fillChance(demand: number, ahead: number, month: number): number {
  const season = SEASON[month - 1]! / 1000;
  const horizon =
    ahead < 0
      ? 1
      : ahead < 8
        ? 0.95
        : ahead < 21
          ? 0.72
          : ahead < 45
            ? 0.45
            : ahead < 90
              ? 0.24
              : 0.1;
  return Math.min(0.97, (demand / 100) * season * horizon);
}

/** Step two: thirteen months of stays, the conversations, reviews, owners, crews and issues. */
export async function seedPeople(
  c: WebContainer,
  fake: FakeProvider,
  input: { orgId: string; userId: string; pastDays: number; futureDays: number },
): Promise<{ bookings: number; threads: number; reviews: number }> {
  const { orgId, userId } = input;
  const places = await loadPlaces(c, orgId);
  const today = c.clock.today("Europe/Lisbon");
  const nowMs = c.clock.now().epochMilliseconds;
  const at = (when: When) => {
    if (typeof when === "number") return new Date(nowMs - when * 60_000).toISOString();
    const [days, time] = when.split(" ") as [string, string];
    const date = today.plusDays(Number(days)).toString();
    return new Date(localToInstant(date, time, "Europe/Lisbon")).toISOString();
  };
  let bookings = 0;
  const r = rng(20261227);
  // nobody is in two places at once, as far as the names go round
  const about = new Set<string>();
  const somebody = (day: number, language?: string) => {
    const near = day > -6 && day < 7;
    const speak = language ? GUESTS.filter((g) => g[3] === language) : GUESTS;
    const fresh = speak.filter((g) => !about.has(g[1]));
    const guest = pick(r, near && fresh.length > 0 ? fresh : speak);
    if (near) about.add(guest[1]);
    return guest;
  };

  await asSystem(c.db.db, orgId, (tx) => seedConnections(tx, orgId, places, at(4)));

  for (const p of places) {
    for (const rt of p.roomTypes)
      for (let u = 0; u < rt.units.length; u++) {
        let day = -input.pastDays + Math.floor(r() * 4);
        const story = STORY[p.key] ?? [];
        while (day < input.futureDays) {
          const date = today.plusDays(day);
          const told = story.find(([from]) => from === day);
          const before = story.find(([from]) => from > day)?.[0] ?? Infinity;
          if (!told && r() > fillChance(p.listing.demand, day, date.month)) {
            day += 1;
            continue;
          }
          const nights = told?.[1] ?? Math.min(pick(r, STAY_LENGTHS), before - day);
          const arrival = date;
          const days: Record<string, number> = {};
          for (let i = 0; i < nights; i++) {
            const d = arrival.plusDays(i).toString();
            days[d] = showcaseRate(rt.baseMinor, d);
          }
          const total = Object.values(days).reduce((a, b) => a + b, 0);
          const channel = pick(r, p.listing.channels);
          const [name, surname, country, language] = somebody(day, told?.[2]);
          const lead = Math.max(1, Math.round(-Math.log(1 - r() * 0.98) * 26));
          // a stay still ahead was booked before now: its lead time is at least the wait to it
          const bookedAgo = Math.max(day <= 0 ? -day + lead : lead - day, 0);
          const sinceBooked = bookedAgo * 1440 + 30 + Math.floor(r() * 900);
          fake.nowSource = () => at(sinceBooked);
          fake.emitBooking({
            propertyId: p.remote,
            roomTypeId: rt.remote,
            ratePlanId: rt.planRemote,
            arrivalDate: arrival.toString(),
            departureDate: arrival.plusDays(nights).toString(),
            days,
            adults: Math.max(1, Math.min(rt.sleeps, 1 + Math.floor(r() * rt.sleeps))),
            otaName: OTA_NAME[channel],
            // Airbnb leaves it open, as in the feed
            ...(channel === "AirBNB"
              ? {}
              : { paymentCollect: channel === "BookingCom" ? "property" : "ota" }),
            otaCommission: Math.round((total * COMMISSION_BPS[channel]) / 10_000),
            customer: {
              name,
              surname,
              country,
              language,
              // one guest in fifteen has stayed before; the rest only share a name
              email: `${`${name}.${surname}`.toLowerCase().replace(/[^a-z.]/g, "")}${r() < 0.07 ? "" : bookings}@example.com`,
            },
          });
          bookings += 1;
          day = Math.min(day + nights + (r() < 0.55 ? 0 : 1 + Math.floor(r() * 2)), before);
        }
      }
    fake.nowSource = () => new Date().toISOString();
    const summary = await ingestProperty(
      {
        provider: withIdMap(c.provider, p.idMap),
        repo: new BookingRepositoryPerCall(c.db.db, orgId, c.crypto),
        clock: c.clock,
        orgId,
      },
      p.id,
      { dedupeKey: `showcase:${p.id}`, requestId: "showcase" },
    );
    c.log.info({ property: p.key, ...summary }, "showcase.bookings");
  }

  await asSystem(c.db.db, orgId, async (tx) => {
    // stays that ended long ago need no turnover planned; the rest go through the outbox as usual
    await tx.execute(sql`
      update outbox_event set published_at = now() where published_at is null and type = 'booking.revision_applied'
        and payload->>'bookingId' in (select id::text from booking where departure_date < ${today.minusDays(3).toString()})`);
    await placeInUnits(tx, orgId, today.toString());
    await seedStayStates(tx, orgId, today.toString(), userId);
    await seedForms(tx, c, orgId, today);
    await seedPayments(tx, orgId, today.toString(), userId);
  });
  const threads = await seedThreads(c, orgId, places, at, today.toString());
  const reviews = await seedReviews(c, orgId, places, at, today.toString());
  await asHost(c, orgId, userId, async (tx) => {
    await seedOwners(tx, c, orgId, userId, places, today);
    await seedOperations(tx, orgId, userId, places, today);
    await seedDoors(tx, c, orgId, places, today);
    await seedMessagingLibrary(tx, c, orgId, userId);
  });
  return { bookings, threads, reviews };
}

/** What the host does by hand: a clean asked for, a code typed in, a repair given to somebody. */
export const asHost = <T>(
  c: WebContainer,
  orgId: string,
  userId: string,
  run: (tx: Tx) => Promise<T>,
): Promise<T> => withTenant(c.db.db, { orgId, actor: { type: "user", id: userId } }, run);

async function seedConnections(tx: Tx, orgId: string, places: PlacedProperty[], syncedAt: string) {
  const ch = new DrizzleChannelRepository(tx, orgId);
  const accounts = new Map<string, string>();
  for (const [code, label] of [
    ["AirBNB", "Airbnb"],
    ["BookingCom", "Booking.com"],
    ["VRBO", "Vrbo"],
  ] as const) {
    const id = Id.next();
    accounts.set(code, id);
    await ch.insertAccount({ id, adapterCode: code, label });
  }
  let n = 4021;
  for (const p of places)
    for (const code of p.listing.channels) {
      const id = Id.next();
      n += 317;
      await ch.insertConnection({
        id,
        propertyId: p.id,
        adapterCode: code,
        channelAccountId: accounts.get(code)!,
        settings: { hotel_id: String(1_000_000 + n) },
      });
      await ch.updateConnection(id, {
        state: "active",
        isActive: true,
        channexChannelId: Id.next(),
        readiness: { ready: true, issues: [] },
        lastPushAt: syncedAt,
      });
      for (const plan of p.idMap.ratePlans)
        await tx.insert(schema.channelMapping).values({
          id: Id.next(),
          orgId,
          connectionId: id,
          ratePlanId: plan.local,
          otaRoomCode: String(n * 100 + 1),
          otaRateCode: "standard",
        });
    }
}

/** Put every stay from last week on in a unit, first free first, so the calendar has no loose bookings. */
async function placeInUnits(tx: Tx, orgId: string, today: string) {
  const rooms = await rawRows<{
    id: string;
    room_type_id: string;
    checkin_date: string;
    checkout_date: string;
  }>(
    tx,
    sql`select br.id, br.room_type_id, br.checkin_date::text, br.checkout_date::text from booking_room br join booking b on b.id = br.booking_id
        where b.org_id = ${orgId} and b.status <> 'cancelled' and br.assigned_unit_id is null and br.checkout_date > ${today}::date - 400
        order by br.checkin_date, br.id`,
  );
  const units = await rawRows<{ id: string; room_type_id: string }>(
    tx,
    sql`select id, room_type_id from unit where org_id = ${orgId} order by name`,
  );
  const freeFrom = new Map<string, string>();
  for (const room of rooms) {
    const unit = units
      .filter((u) => u.room_type_id === room.room_type_id)
      .find((u) => (freeFrom.get(u.id) ?? "") <= room.checkin_date);
    if (!unit) continue;
    freeFrom.set(unit.id, room.checkout_date);
    await tx.execute(
      sql`update booking_room set assigned_unit_id = ${unit.id} where id = ${room.id}`,
    );
  }
}

async function seedStayStates(tx: Tx, orgId: string, today: string, userId: string) {
  await tx.execute(sql`
    insert into stay_state (org_id, booking_room_id, booking_id, state, checked_in_at, checked_out_at, updated_by)
    select b.org_id, br.id, b.id, case when b.departure_date < ${today} then 'checked_out' else 'checked_in' end,
           (b.arrival_date + time '17:10') at time zone 'Europe/Lisbon',
           case when b.departure_date < ${today} then (b.departure_date + time '10:40') at time zone 'Europe/Lisbon' end, ${userId}
    from booking b join booking_room br on br.booking_id = b.id
    where b.org_id = ${orgId} and b.status <> 'cancelled' and b.arrival_date < ${today}
    on conflict (booking_room_id) do nothing`);
}

/** Those who travel with the guests of the check-in forms. */
const WITH_THEM = ["Alex", "Sam", "Robin", "Mika", "Noa", "Kim", "Toni"];

/** Most guests of these days have filled in their check-in form; the later they come, the fewer. */
async function seedForms(tx: Tx, c: WebContainer, orgId: string, today: LocalDate) {
  const stays = await rawRows<{
    id: string;
    name: string;
    surname: string;
    adults: number;
    ahead: number;
  }>(
    tx,
    sql`select b.id, g.name_enc as name, g.surname_enc as surname, b.arrival_date - ${today.toString()}::date as ahead,
          coalesce((select sum((br.occupancy->>'adults')::int) from booking_room br where br.booking_id = b.id), 1)::int as adults
        from booking b join guest g on g.id = b.guest_id
        where b.org_id = ${orgId} and b.status <> 'cancelled' and b.departure_date > ${today.toString()} and b.arrival_date <= ${today.plusDays(5).toString()}
        order by b.arrival_date, b.id`,
  );
  const engine = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
  for (const [i, s] of stays.entries()) {
    // who is there has filled it in but for one, who comes this week every other
    if (s.ahead < 0 ? i === 3 : i % (s.ahead < 2 ? 3 : 2) === 0) continue;
    const [name, surname] = [await c.crypto.open(s.name), await c.crypto.open(s.surname)];
    await engine.savePreCheckin(s.id, {
      arrivalTime: ["16:30", "18:00", "19:30", "21:00"][i % 4]!,
      idDocumentRef: null,
      preferences: i % 5 === 0 ? "Two single beds, please, if that is possible." : null,
      guests: Array.from({ length: s.adults }, (_, k) => ({
        name: k === 0 ? name : WITH_THEM[(i + k) % WITH_THEM.length]!,
        surname,
      })),
    });
    const day = today.plusDays(Math.min(s.ahead, 0) - 1 - (i % 2)).toString();
    const done = localToInstant(day, `${String(10 + (i % 10))}:24`, "Europe/Lisbon");
    await tx.execute(
      sql`update pre_checkin set completed_at = ${new Date(done).toISOString()}::timestamptz where booking_id = ${s.id}`,
    );
  }
}

/** Booking.com's guests pay at the place. The last few still owe, as on any real morning. */
async function seedPayments(tx: Tx, orgId: string, today: string, userId: string) {
  const stays = await rawRows<{
    id: string;
    propertyId: string;
    currency: string;
    total: number;
    at: string;
  }>(
    tx,
    sql`select b.id, b.property_id as "propertyId", b.currency, b.total_amount_minor::int as total,
          ${isoAt(sql`((b.arrival_date + time '17:20') at time zone 'Europe/Lisbon')`)} as at
        from booking b
        where b.org_id = ${orgId} and b.status <> 'cancelled' and b.payment_collect = 'property'
          and b.arrival_date < ${today}
        order by b.departure_date desc, b.id offset 6`,
  );
  for (let i = 0; i < stays.length; i += 400) {
    const some = stays.slice(i, i + 400).map((s) => ({ ...s, folioId: Id.next() }));
    await tx.insert(schema.folio).values(
      some.map((s) => ({
        id: s.folioId,
        orgId,
        propertyId: s.propertyId,
        bookingId: s.id,
        currency: s.currency,
      })),
    );
    await tx.insert(schema.payment).values(
      some.map((s, k) => ({
        id: Id.next(),
        orgId,
        folioId: s.folioId,
        method: k % 5 === 0 ? "cash" : "card",
        amountMinor: s.total,
        receivedAt: s.at,
        createdBy: userId,
      })),
    );
  }
}

async function seedThreads(
  c: WebContainer,
  orgId: string,
  places: PlacedProperty[],
  at: (when: When) => string,
  today: string,
): Promise<number> {
  let n = 0;
  for (const t of THREADS) {
    const p = places.find((x) => x.key === t.listing);
    if (!p) continue;
    await asSystem(c.db.db, orgId, async (tx) => {
      const where = {
        in_house: sql`b.arrival_date < ${today} and b.departure_date > ${today}`,
        next: sql`b.arrival_date >= ${today}`,
        later: sql`b.arrival_date > ${today}::date + 10`,
        past: sql`b.departure_date < ${today}`,
        inquiry: sql`false`,
      }[t.stay];
      // somebody who speaks the language of the messages, among the stays nearest to today
      const [b] = await rawRows<{
        id: string;
        cid: string;
        ota: string;
        name: string;
        surname: string;
        lang: string;
      }>(
        tx,
        sql`select * from (
              select b.id, b.channex_booking_id as cid, b.ota_name as ota, g.name_enc as name, g.surname_enc as surname, g.language as lang,
                abs(b.arrival_date - ${today}::date) as far
              from booking b join guest g on g.id = b.guest_id where b.property_id = ${p.id} and b.status <> 'cancelled' and ${where} order by far limit 6
            ) near order by (lang = ${t.language}) desc, far limit 1`,
      );
      const guestName = b
        ? `${await c.crypto.open(b.name)} ${await c.crypto.open(b.surname)}`
        : t.guest
          ? `${t.guest[0]} ${t.guest[1]}`
          : "Guest";
      const threadId = Id.next();
      const last = t.messages.at(-1)!;
      const repo = new DrizzleMessagingRepository(tx, orgId, c.crypto);
      const r = await repo.upsertFromProvider(
        p.id,
        {
          id: threadId,
          propertyId: p.id,
          provider: b?.ota ?? "AirBNB",
          ...(b ? { bookingId: b.cid } : {}),
          kind: b ? "booking" : "inquiry",
          state: "open",
          guestName,
          guestLanguage: b?.lang ?? t.language,
          updatedAt: at(last[0]),
          messages: t.messages.map(([ago, who, body]) => ({
            id: Id.next(),
            direction: who === "guest" ? ("inbound" as const) : ("outbound" as const),
            body,
            sentAt: at(ago),
          })),
        } as never,
        at(0),
      );
      n += 1;
      // read up to the last answer: only what came after it is still unread
      const lastHost = t.messages.map((m) => m[1]).lastIndexOf("host");
      await tx.execute(
        sql`update message_thread set unread_count = ${t.messages.length - 1 - lastHost} where id = ${r.threadId}`,
      );
    });
  }
  return n;
}

async function seedReviews(
  c: WebContainer,
  orgId: string,
  places: PlacedProperty[],
  at: (minutesAgo: number) => string,
  today: string,
): Promise<number> {
  let n = 0;
  for (const [key, rating, text, daysAgo, answer] of REVIEWS) {
    const p = places.find((x) => x.key === key);
    if (!p) continue;
    await asSystem(c.db.db, orgId, async (tx) => {
      const [b] = await rawRows<{ cid: string; name: string }>(
        tx,
        sql`select b.channex_booking_id as cid, g.name_enc as name from booking b join guest g on g.id = b.guest_id
            where b.property_id = ${p.id} and b.status <> 'cancelled' and b.departure_date <= ${today}::date - ${daysAgo}::int order by b.departure_date desc limit 1`,
      );
      await new DrizzleMessagingRepository(tx, orgId, c.crypto).upsertReview(
        p.id,
        {
          id: Id.next(),
          ...(b ? { bookingId: b.cid, guestName: await c.crypto.open(b.name) } : {}),
          rating,
          text,
          ota: key === "largo" || key === "ribeira" ? "Booking.com" : "AirBNB",
          insertedAt: at(daysAgo * 1440),
          canRespond: true,
          ...(answer ? { response: answer } : {}),
        },
        at(0),
      );
      n += 1;
    });
  }
  return n;
}

async function seedOwners(
  tx: Tx,
  c: WebContainer,
  orgId: string,
  userId: string,
  places: PlacedProperty[],
  today: LocalDate,
) {
  const repo = new DrizzleOwnerRepository(tx, orgId, c.crypto);
  const terms = (
    rateBps: number,
  ): Omit<AgreementTerms, "id" | "version" | "ownerId" | "propertyId"> => ({
    unitIds: null,
    model: { kind: "commission_pct", rateBps },
    commissionBasis: "net_of_ota_commission",
    deductibles: {
      maintenance: { kind: "at_cost" },
      consumables: { kind: "marked_up", markupBps: 1000 },
    },
    cleaningFees: { kind: "kept" },
    ownerStays: { kind: "at_cost", nightlyMinor: 4500 },
    ownerStayAllowanceNights: 21,
    payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 5000, holdBackBps: 0 },
    vat: { onFee: true, rateBps: 2300 },
    currency: "EUR",
    effectiveFrom: today.minusDays(380).toString().slice(0, 8) + "01",
    effectiveTo: null,
  });
  for (const [name, type, email, keys, rate] of [
    ["Teresa Almeida", "individual", "teresa.almeida@example.com", ["belem", "sintra"], 2000],
    [
      "Atlântico Homes Lda",
      "company",
      "contas@atlantico-homes.example.com",
      ["cascais", "ericeira"],
      1800,
    ],
    ["João Pinheiro", "individual", "joao.pinheiro@example.com", ["ribeira"], 2200],
  ] as const) {
    const ownerId = await repo.createOwner({ name, type, email, locale: "en" } as never);
    const id = typeof ownerId === "string" ? ownerId : (ownerId as { id: string }).id;
    await repo.setPayoutDetails(id, "PT50000201231234567890154");
    for (const key of keys) {
      const p = places.find((x) => x.key === key);
      if (p)
        await repo.saveAgreement({
          ...terms(rate),
          ownerId: id,
          propertyId: p.id,
          createdBy: userId,
        });
    }
  }
  const lastMonth = today.minusDays(today.day + 9);
  for (const [key, category, vendor, description, amountMinor, offset] of [
    ["belem", "maintenance", "Canalizações Rato", "Kitchen tap replaced", 8900, 0],
    ["cascais", "consumables", "Makro", "Coffee, soap and paper for the month", 4260, 3],
    ["ribeira", "maintenance", "ElectroPorto", "Two sockets repaired", 6500, 5],
    ["ericeira", "linen", "Lavandaria Mar", "New sheets, four beds", 18400, 2],
  ] as const) {
    const p = places.find((x) => x.key === key);
    if (!p) continue;
    await tx.insert(schema.ownerExpense).values({
      id: Id.next(),
      orgId,
      propertyId: p.id,
      date: lastMonth.plusDays(offset).toString(),
      category,
      vendor,
      description,
      amountMinor,
      currency: "EUR",
      state: key === "ericeira" ? "submitted" : "approved",
      submittedBy: userId,
      ...(key === "ericeira" ? {} : { approvedBy: userId, approvedAt: new Date().toISOString() }),
    });
  }
}

async function seedOperations(
  tx: Tx,
  orgId: string,
  userId: string,
  places: PlacedProperty[],
  today: LocalDate,
) {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const people: string[] = [];
  for (const [name, email] of [
    ["Ana Marques", "ana.marques"],
    ["Rui Tavares", "rui.tavares"],
    ["Inês Lopes", "ines.lopes"],
  ] as const) {
    const id = Id.next();
    people.push(id);
    await tx
      .insert(schema.user)
      .values({ id, name, email: `${email}+${orgId.slice(-6)}@example.com` });
    await tx.insert(schema.orgMembership).values({ userId: id, orgId });
    await tx.insert(schema.grant).values({
      id: Id.next(),
      orgId,
      subjectType: "user",
      subjectId: id,
      roleKey: "cleaner",
      scopeType: "organization",
      scopeId: orgId,
      createdBy: userId,
    });
  }
  // somebody without an account: their link opens their cleans in Portuguese (spec 08 §8.7a)
  const fatima = await (
    await identity(tx)
  ).addByLink({
    ...{ orgId: orgId as Id, name: "Fátima Duarte", locale: "pt", roleKey: "cleaner" },
    ...{ phone: null, email: null, addedBy: userId as Id },
  });
  if (!fatima.ok) throw fatima.error;
  const lisbon = Id.next();
  const porto = Id.next();
  await ops.insertCrew({
    id: lisbon,
    name: "Lisbon crew",
    serviceArea: "Lisbon, Cascais, Sintra, Ericeira",
    lat: "38.7223",
    lng: "-9.1393",
  });
  await ops.insertCrew({
    id: porto,
    name: "Porto crew",
    serviceArea: "Porto",
    lat: "41.1496",
    lng: "-8.6109",
  });
  await ops.addCrewMember(lisbon, people[0]!);
  await ops.addCrewMember(lisbon, people[1]!);
  await ops.addCrewMember(porto, people[2]!);
  const at = (key: string) => places.find((p) => p.key === key);
  const cleaning = new DrizzleCleaningRepository(tx, orgId);
  // a clean a week for guests who stay long; the house with the garden takes twice as long; and
  // three places have somebody who always cleans them, so nobody gives those cleans out
  await cleaning.setHabits(null, { minutes: 120, every: 7 });
  for (const [key, own] of [
    ["belem", { minutes: 240 }],
    ["principe", { minutes: 75 }],
    ["ericeira", { who: fatima.value.user.id }],
    ["ribeira", { who: people[2]! }],
    ["foz", { who: people[2]! }],
  ] as const) {
    const p = at(key);
    if (p) await cleaning.setHabits(p.id, own);
  }
  for (const [taskType, key, rows] of [
    [
      "changeover",
      null,
      [
        "Change all bed linen and towels",
        "Clean the kitchen and empty the fridge*",
        "Clean the bathroom, check the drains*",
        "Refill coffee, soap and paper",
        "Every key back in its place",
      ],
    ],
    ["mid_stay", null, ["Fresh towels and bed linen", "Clean the bathroom", "Empty the bins"]],
    ["inspection", null, ["Everything in its place*", "Hot water and Wi-Fi", "Welcome basket"]],
    ["changeover", "belem", ["Water the garden", "Garden furniture under the roof"]],
    ["changeover", "ericeira", ["Rinse the surfboards and wetsuits"]],
  ] as const) {
    const p = key === null ? null : at(key);
    if (p !== undefined)
      await cleaning.saveChecklist({
        taskType,
        propertyId: p?.id ?? null,
        items: checklistItems(
          rows.map((r) => ({ label: r.replace(/\*$/, ""), requiresPhoto: r.endsWith("*") })),
        ),
      });
  }
  for (const [key, days, type, notes] of [
    ["chiado", 7, "deep", "The oven and the windows on the terrace side"],
    ["cascais", 3, "inspection", "They were here in May and come back: check the sofa bed"],
  ] as const) {
    const p = at(key);
    if (p)
      await ops.addClean({
        propertyId: p.id,
        unitId: p.roomTypes[0]!.units[0]!,
        date: today.plusDays(days).toString(),
        type,
        from: "11:00",
        to: "15:00",
        notes,
        assigneeId: null,
        crewId: null,
      });
  }
  for (const [key, description, severity, category, whose] of [
    ["alfama", "No hot water: the boiler shows error E9", "urgent", "plumbing", null],
    ["ribeira", "Shower drains slowly", "normal", "plumbing", people[2]!],
    ["chiado", "Terrace light flickers", "low", "electrical", null],
  ] as const) {
    const p = places.find((x) => x.key === key);
    if (p)
      await tx.insert(schema.maintenanceIssue).values({
        id: Id.next(),
        orgId,
        propertyId: p.id,
        severity,
        category,
        description,
        state: whose ? "assigned" : "open",
        assigneeId: whose,
        reportedBy: userId,
      });
  }
  const belem = places.find((p) => p.key === "belem");
  if (belem)
    await ops.insertBlock({
      id: Id.next(),
      propertyId: belem.id,
      roomTypeId: belem.roomTypes[0]!.id,
      unitId: belem.roomTypes[0]!.units[0]!,
      dateFrom: today.plusDays(96).toString(),
      dateTo: today.plusDays(103).toString(),
      reason: "owner_stay",
      reducesAvailability: true,
      note: "Teresa and her family",
    });
}

/** So many guests of the next days whose code nobody has put into the lock's app yet. */
const LEFT_TO_DO = 2;

/**
 * Where each door is said, and who has been told: guests who are there know their code. The lock's
 * app has those of the coming days but for the last ones; a door that knows one code at a time has
 * that of whoever is there, until the clean before the next guest.
 */
async function seedDoors(
  tx: Tx,
  c: WebContainer,
  orgId: string,
  places: PlacedProperty[],
  today: LocalDate,
) {
  const repo = new DrizzleAccessRepository(tx, orgId, c.crypto);
  const nowIso = c.clock.now().toString();
  for (const p of places) {
    const door = DOORS[p.key];
    if (!door) continue;
    const { way, opens = "door", code = null, digits = 6, setter = "office" } = door;
    const rooms = door.roomDigits ? p.roomTypes.flatMap((rt) => rt.units) : [];
    const from = today.minusDays(door.saidDaysAgo).toString();
    const said = new Date(localToInstant(from, "10:30", "Europe/Lisbon")).toISOString();
    await repo.saveWays(
      p.id,
      [
        {
          unitId: null,
          way,
          opens,
          code,
          digits,
          setter,
          notes: door.notes,
          mainLocale: "en",
          staffNote: door.staffNote ?? null,
        },
        ...rooms.map((unitId) => ({
          unitId,
          way: "per_guest" as const,
          opens: "door" as const,
          code: null,
          digits: door.roomDigits!,
          setter: "office" as const,
          notes: {},
          mainLocale: "en",
          staffNote: null,
        })),
      ],
      said,
    );
    if (way !== "met")
      await codesOfPastGuests(tx, repo, p.id, { from, said, today, nowIso }, [
        { unitId: null, opens, code, digits },
        ...rooms.map((unitId) => ({
          unitId,
          opens: "door" as const,
          code: null,
          digits: door.roomDigits!,
        })),
      ]);
    await planAccess({ clock: c.clock, crypto: c.crypto }, tx, orgId, { propertyId: p.id });
  }
  const due = await repo.toSet({ nowIso, untilIso: `${today.plusDays(7).toString()}T00:00:00Z` });
  const inTheApp = due.filter((d) => !d.alone);
  const soon = inTheApp.filter((d) => d.arrivalDate <= today.plusDays(2).toString());
  const waiting = new Set(
    soon
      .filter((d) => d.arrivalDate > today.toString())
      .slice(-LEFT_TO_DO)
      .map((d) => d.id),
  );
  const there = await rawRows<{ id: string; propertyId: string }>(
    tx,
    sql`select distinct b.id, b.property_id as "propertyId" from stay_state ss join booking b on b.id = ss.booking_id
        where ss.org_id = ${orgId} and ss.state = 'checked_in'`,
  );
  const lived = new Set(there.map((s) => s.propertyId));
  const known = new Set<string>();
  for (const d of due) {
    const door = `${d.propertyId}:${d.unitId ?? ""}`;
    const comes = d.arrivalDate >= today.toString();
    if (d.alone ? known.has(door) || (comes && lived.has(d.propertyId)) : waiting.has(d.id))
      continue;
    known.add(door);
    // typed in the evening before, or yesterday evening for whoever is still to come
    const eve = LocalDate.parse(comes ? today.toString() : d.arrivalDate).minusDays(1);
    const typed = localToInstant(eve.toString(), "18:10", "Europe/Lisbon");
    await repo.markSet(d.id, new Date(typed).toISOString());
  }
  // a code is as old as its booking, and on the door a while later
  await tx.execute(sql`
    update access_credential c set issued_at = least(c.issued_at, b.made + interval '1 minute'),
      set_at = case when c.set_at is null then null else least(now(), greatest(c.set_at, b.made + interval '20 minutes')) end
    from (select booking_id, min(inserted_at)::timestamptz as made from booking_revision where org_id = ${orgId} group by booking_id) b
    where b.booking_id = c.booking_id and c.org_id = ${orgId} and c.made_by <> 'fixed'`);
  for (const s of there) await repo.markTold(s.id);
}

/** So many days back every guest still has the code that was made for them. */
const CODES_KEPT_DAYS = 14;

/** Whoever has left already was told a code too: everybody's, or the one made for them. */
async function codesOfPastGuests(
  tx: Tx,
  repo: DrizzleAccessRepository,
  propertyId: string,
  at: { from: string; said: string; today: LocalDate; nowIso: string },
  doors: ReadonlyArray<{
    unitId: string | null;
    opens: "door" | "key_box";
    code: string | null;
    digits: number;
  }>,
) {
  const were = await rawRows<{
    id: string;
    arrivalDate: string;
    departureDate: string;
    units: Array<string | null>;
  }>(
    tx,
    sql`select b.id, b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", array_agg(br.assigned_unit_id) as units
        from booking b join booking_room br on br.booking_id = b.id
        where b.property_id = ${propertyId} and b.status <> 'cancelled' and b.arrival_date > ${at.from}::date and b.departure_date <= ${at.today.toString()}
        group by b.id order by b.departure_date, b.id`,
  );
  const kept = at.today.minusDays(CODES_KEPT_DAYS).toString();
  const r = rng(were.length);
  for (const b of were) {
    const window = credentialWindow({ ...b, timezone: "Europe/Lisbon" });
    if (Date.parse(window.validTo) > Date.parse(at.nowIso)) continue;
    const eve = LocalDate.parse(b.arrivalDate).minusDays(1).toString();
    const typed = new Date(localToInstant(eve, "18:10", "Europe/Lisbon")).toISOString();
    for (const d of doors) {
      if (d.unitId !== null && !b.units.includes(d.unitId)) continue;
      if (d.code === null && b.departureDate < kept) continue;
      const code = d.code ?? guestCode(d.digits, (below) => Math.floor(r() * below));
      await repo.issue(
        [
          {
            propertyId,
            bookingId: b.id,
            unitId: d.unitId,
            opens: d.opens,
            madeBy: d.code === null ? "guest" : "fixed",
            code,
            window,
            set: true,
            hours: false,
            issuedBy: "showcase",
          },
        ],
        d.code === null ? typed : at.said,
      );
    }
  }
  await tx.execute(
    sql`update access_credential set delivery_state = 'delivered' where property_id = ${propertyId}`,
  );
}

/** The six usual messages, switched off as a new customer finds them, and a few replies kept to hand. */
async function seedMessagingLibrary(tx: Tx, c: WebContainer, orgId: string, userId: string) {
  const t = await getTranslations({ locale: "en", namespace: "automatic" });
  const journey = new DrizzleJourneyRepository(tx, orgId, c.crypto);
  for (const m of READY_MADE.filter((r) => r.usual))
    await journey.save(
      null,
      {
        name: t(`ready.${m.key}`),
        trigger: m.trigger,
        offsetDays: m.offsetDays ?? null,
        atLocalTime: m.atLocalTime ?? null,
        conditions: { ...m.conditions },
        texts: m.texts,
        mainLocale: "en",
        quietHours: m.quietHours ?? null,
        madeFrom: m.key,
      },
      c.clock.now().toString(),
    );
  const repo = new DrizzleMessagingRepository(tx, orgId, c.crypto);
  for (const [name, category, texts] of SAVED_REPLIES)
    for (const [locale, body] of Object.entries(texts))
      await repo.saveTemplate({
        name,
        category,
        locale,
        channelScope: null,
        body,
        createdBy: userId,
      });
}
const SAVED_REPLIES: ReadonlyArray<[string, string, Record<string, string>]> = [
  [
    "Luggage",
    "arrival",
    {
      en: "Hi {{guest.first_name}}, you can leave your luggage with us from 10:00 on the day you arrive and until 18:00 on the day you leave. Just tell us when you will be there.",
      fr: "Bonjour {{guest.first_name}}, vous pouvez nous laisser vos bagages dès 10:00 le jour de votre arrivée et jusqu'à 18:00 le jour de votre départ. Dites-nous simplement à quelle heure vous passez.",
    },
  ],
  [
    "Taxi from the airport",
    "arrival",
    {
      en: "Hi {{guest.first_name}}, a taxi from the airport takes about 25 minutes and costs around 20 euros. The address to show the driver: {{property.address}}",
    },
  ],
  [
    "Receipt",
    "booking",
    {
      en: "Hi {{guest.first_name}}, of course. Please tell us the name and address that should be on the receipt, and you will have it here within a day.",
    },
  ],
];
