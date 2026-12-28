import {
  checklistItems,
  createProperty,
  Id,
  ingestProperty,
  LocalDate,
  READY_MADE,
  type AgreementTerms,
  type Id as IdT,
  type PropertyInput,
} from "@pms/core";
import {
  asSystem,
  BookingRepositoryPerCall,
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
  type Tx,
} from "@pms/db";
import { withIdMap, type FakeProvider } from "@pms/connectivity";
import { getTranslations } from "next-intl/server";
import type { WebContainer } from "../container";
import { GUESTS, GUIDE, LISTINGS, REVIEWS, THREADS, type ShowcaseListing } from "./data";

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
          webhookCredentials: async () => ({
            token: c.crypto.randomToken(24),
            secretSealed: await c.crypto.seal(c.crypto.randomToken(32)),
          }),
        },
        spec,
      );
      if (!made.ok) throw made.error;
      const id = made.value.property.id;
      out.push({ key: l.key, id });
      await repo.saveProvisioning(id, { step: "group", refs: {}, attempts: 0, lastError: null });
      await repo.setHouseTimes(id, { checkInTime: "16:00", checkOutTime: "11:00" }, () =>
        Id.next(),
      );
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
            sections: Object.entries(GUIDE)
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

interface PlacedProperty {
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
const COMMISSION_BPS = { AirBNB: 300, BookingCom: 1500, VRBO: 800 } as const;

async function loadPlaces(c: WebContainer, orgId: string): Promise<PlacedProperty[]> {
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
  const at = (minutesAgo: number) => new Date(nowMs - minutesAgo * 60_000).toISOString();
  let bookings = 0;
  const r = rng(20261227);

  await asSystem(c.db.db, orgId, (tx) => seedConnections(tx, orgId, places, at(4)));

  for (const p of places) {
    for (const rt of p.roomTypes)
      for (let u = 0; u < rt.units.length; u++) {
        let day = -input.pastDays + Math.floor(r() * 4);
        while (day < input.futureDays) {
          const date = today.plusDays(day);
          if (r() > fillChance(p.listing.demand, day, date.month)) {
            day += 1;
            continue;
          }
          const nights = pick(r, STAY_LENGTHS);
          const arrival = date;
          const days: Record<string, number> = {};
          for (let i = 0; i < nights; i++) {
            const d = arrival.plusDays(i).toString();
            days[d] = showcaseRate(rt.baseMinor, d);
          }
          const total = Object.values(days).reduce((a, b) => a + b, 0);
          const channel = pick(r, p.listing.channels);
          const [name, surname, country, language] = pick(r, GUESTS);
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
            paymentCollect: channel === "BookingCom" ? "property" : "ota",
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
          day += nights + (r() < 0.55 ? 0 : 1 + Math.floor(r() * 2));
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
    await seedPayments(tx, orgId, today.toString(), userId);
  });
  const threads = await seedThreads(c, orgId, places, at, today.toString());
  const reviews = await seedReviews(c, orgId, places, at);
  await asSystem(c.db.db, orgId, async (tx) => {
    await seedOwners(tx, c, orgId, userId, places, today);
    await seedOperations(tx, orgId, userId, places, today);
    await seedMessagingLibrary(tx, c, orgId, userId);
  });
  return { bookings, threads, reviews };
}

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
  at: (minutesAgo: number) => string,
  today: string,
): Promise<number> {
  let n = 0;
  for (const t of THREADS) {
    const p = places.find((x) => x.key === t.listing);
    if (!p) continue;
    await asSystem(c.db.db, orgId, async (tx) => {
      const where = {
        in_house: sql`b.arrival_date <= ${today} and b.departure_date > ${today}`,
        next: sql`b.arrival_date > ${today}`,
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
): Promise<number> {
  let n = 0;
  for (const [key, rating, text, daysAgo, answer] of REVIEWS) {
    const p = places.find((x) => x.key === key);
    if (!p) continue;
    await asSystem(c.db.db, orgId, async (tx) => {
      const [b] = await rawRows<{ cid: string; name: string }>(
        tx,
        sql`select b.channex_booking_id as cid, g.name_enc as name from booking b join guest g on g.id = b.guest_id
            where b.property_id = ${p.id} and b.status <> 'cancelled' and b.departure_date <= current_date - ${daysAgo}::int order by b.departure_date desc limit 1`,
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
  // a clean a week for guests who stay long; the house with the garden takes twice as long
  await cleaning.setHabits(null, { minutes: 120, every: 7 });
  for (const [key, own] of [
    ["belem", { minutes: 240 }],
    ["principe", { minutes: 75 }],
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
        "Keys back in the box, code changed",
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
    ["chiado", 3, "deep", "The oven and the windows on the terrace side"],
    ["cascais", 2, "inspection", "Guests come back who stayed in May: check the sofa bed"],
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
  for (const [key, description, severity, category, state] of [
    ["alfama", "No hot water: the boiler shows error E9", "urgent", "plumbing", "open"],
    ["ribeira", "Shower drains slowly", "normal", "plumbing", "assigned"],
    ["chiado", "Terrace light flickers", "low", "electrical", "open"],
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
        state,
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
      note: "Teresa, Easter week",
    });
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
