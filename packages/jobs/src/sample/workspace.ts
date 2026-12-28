import {
  createProperty,
  Id,
  LocalDate,
  localToInstant,
  projectRevision,
  withoutGuest,
  type BookingRevisionPayload,
  type Clock,
  type Crypto,
  type Mailer,
  type PropertyInput,
} from "@pms/core";
import { mulberry32 } from "@pms/connectivity";
import {
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleGuideRepository,
  DrizzleIdentityRepository,
  DrizzleMessagingRepository,
  DrizzleMaintenanceRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  schema,
  sql,
  writeParts,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { nightlyRollups, computeAlerts } from "../analytics.js";
import { recountAhead } from "../availability.js";
import { PLAN_WINDOW_DAYS } from "../operations.js";
import { executePayout, generateStatement, initiatePayout, sendStatement } from "../owners.js";
import { chunked } from "./bulk.js";
import { samplePayouts } from "./sandbox.js";
import { samplePhotos } from "./cover.js";
import { BOOKING_COM, neverCame, sampleCards, sampleNoShow } from "./booking-com.js";
import { sampleGuestMoney } from "./guest-money.js";
import {
  CHANGED_MIND,
  comesAgain,
  contacts,
  PARTY_HOST,
  sampleGuestRow,
  sampleRegulars,
  whoStays,
  type SampleGuest,
} from "./guests.js";
import { NEGLECTED, NOT_ON_BOOKING, sampleOversights } from "./oversights.js";
import { samplePriceRules } from "./price-rules.js";
import { sampleForms, sampleTold } from "./told.js";
import {
  SAMPLE_CHECKLIST,
  SAMPLE_CONVERSATIONS,
  SAMPLE_EXPENSES,
  SAMPLE_ISSUES,
  SAMPLE_LISTINGS,
  SAMPLE_OWNERS,
  SAMPLE_REVIEWS,
  SAMPLE_ZONE,
  type SampleListing,
} from "./data.js";

/**
 * The sample portfolio (spec 12 §12.3b): a workspace of its own, filled with a small
 * manager's last year and next five months, so someone can judge the product before
 * connecting anything. It is a separate organization flagged `settings.sample`, whose traffic
 * never leaves the building (`sandbox.ts`).
 *
 * Persona: the owner-operator deciding whether to switch and the self-hosting developer
 * trying the software (spec 02 §2.2).
 */
export interface SampleDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  mailer: Mailer;
}

export interface SampleWorkspace {
  orgId: string;
  slug: string;
  properties: number;
  bookings: number;
  threads: number;
}

const DAY = 86_400_000;
/** The word on a card beside a router that does not exist, so that guests of the sample can be told one. */
const SAMPLE_WIFI = "sardinha-2026";
/** A year back, so every report has last year's month to compare with. */
const HISTORY_DAYS = 365;
const FUTURE_DAYS = 160;
const HORIZON_DAYS = 400;

/** Share of nights sold by how far away they are, before the listing's own luck. */
function pace(daysAhead: number): number {
  if (daysAhead < 0) return 0.84;
  if (daysAhead < 10) return 0.8;
  if (daysAhead < 25) return 0.62;
  if (daysAhead < 50) return 0.44;
  if (daysAhead < 90) return 0.26;
  return 0.12;
}

/** Price of one night: season and a little noise, whole euros, integer cents. */
function ownPriceMinor(baseMinor: number, d: LocalDate, rand: () => number): number {
  const seasonBps = [
    7_800, 8_000, 8_900, 10_200, 10_900, 12_300, 13_800, 14_600, 12_100, 10_300, 8_400, 9_200,
  ][d.month - 1]!;
  const noiseBps = 9_700 + Math.floor(rand() * 600);
  const minor = Math.round((baseMinor * seasonBps) / 10_000);
  return Math.round((minor * noiseBps) / 1_000_000) * 100;
}

/** What a guest paid for it: the weekend rule was already there when they booked. */
function soldMinor(baseMinor: number, d: LocalDate, rand: () => number): number {
  const own = ownPriceMinor(baseMinor, d, rand);
  return d.dayOfWeek === 5 || d.dayOfWeek === 6 ? Math.round((own * 112) / 10_000) * 100 : own;
}

const CHANNELS = [
  { name: "Airbnb", share: 46, markupBps: 0, commissionBps: 1_550, collect: "ota" as const },
  {
    name: "Booking.com",
    share: 30,
    markupBps: 800,
    commissionBps: 1_500,
    collect: "property" as const,
  },
  { name: "Vrbo", share: 8, markupBps: 500, commissionBps: 800, collect: "ota" as const },
  { name: "Expedia", share: 4, markupBps: 800, commissionBps: 1_800, collect: "ota" as const },
  { name: "direct", share: 12, markupBps: 0, commissionBps: 0, collect: "property" as const },
];

const pick = <T>(xs: readonly T[], r: number): T => xs[Math.floor(r * xs.length) % xs.length]!;

/** Two nights from a Friday, far enough ahead that most rooms are still free. */
function partyWeekend(today: LocalDate): { arrival: LocalDate; departure: LocalDate } {
  let arrival = today.plusDays(66);
  while (arrival.dayOfWeek !== 5) arrival = arrival.plusDays(1);
  return { arrival, departure: arrival.plusDays(2) };
}

interface Stay {
  propertyId: string;
  listing: SampleListing;
  roomTypeId: string;
  ratePlanId: string;
  unitId: string;
  arrival: LocalDate;
  departure: LocalDate;
  nightly: Record<string, number>;
  channel: (typeof CHANNELS)[number];
  guest: SampleGuest;
  bookedOn: LocalDate;
  cancelled: boolean;
  /** Was to come yesterday, and never did. */
  never?: true;
  adults: number;
  children: number;
}

/** A stay before it is anybody's: only a few are somebody's from the start. */
type Drawn = Omit<Stay, "guest"> & { guest?: SampleGuest };

/** One listing with the rooms that were made for it. */
interface Made {
  listing: SampleListing;
  propertyId: string;
  rooms: Array<{
    roomTypeId: string;
    ratePlanId: string;
    unitIds: string[];
    baseMinor: number;
    sleeps: number;
    whole: boolean;
  }>;
}

export interface SeededBooking {
  id: string;
  guestId: string;
  roomId: string;
  channexBookingId: string;
  stay: Stay;
  totalMinor: number;
  bookedAt: string;
}

export async function createSampleWorkspace(
  deps: SampleDeps,
  input: {
    userId: string;
    seed?: number;
    name?: string;
    historyDays?: number;
    futureDays?: number;
  },
): Promise<SampleWorkspace> {
  const orgId = Id.next();
  const slug = `sample-${orgId.slice(-8)}`;
  const seed = input.seed ?? 20_261_227;
  const rand = mulberry32(seed);
  const history = input.historyDays ?? HISTORY_DAYS;
  const future = input.futureDays ?? FUTURE_DAYS;
  const nowMs = deps.clock.now().epochMilliseconds;
  const nowIso = deps.clock.now().toString();
  const today = deps.clock.today(SAMPLE_ZONE);
  const hoursAgo = (h: number): string => new Date(nowMs - h * 3_600_000).toISOString();

  const listings: Array<{ propertyId: string } & Pick<SampleListing, "group" | "title">> = [];
  let missed: SeededBooking | undefined;
  const counts = await asSystem(deps.db, orgId, async (tx) => {
    const identity = new DrizzleIdentityRepository(tx);
    await identity.createOrganization({
      id: orgId,
      name: input.name ?? "Sample portfolio",
      slug,
      country: "PT",
      defaultCurrency: "EUR",
      locale: "en",
      state: "active",
    });
    await tx.execute(
      sql`update organization set settings = settings || jsonb_build_object('sample', true, 'payout_four_eyes_minor', 100000000) where id = ${orgId}`,
    );
    await identity.createGrant({
      id: Id.next(),
      orgId,
      subjectType: "user",
      subjectId: input.userId as Id,
      roleKey: "org_owner",
      customRoleId: null,
      scopeType: "organization",
      scopeId: orgId,
      overrides: null,
      expiresAt: null,
      createdBy: input.userId as Id,
    });

    // ---- groups and listings -----------------------------------------------------------------
    const groups = new Map<string, string>();
    for (const g of new Set(SAMPLE_LISTINGS.map((l) => l.group))) {
      const id = Id.next();
      groups.set(g, id);
      await tx.insert(schema.propertyGroup).values({ id, orgId, name: g, kind: "city" });
    }
    const repo = new DrizzlePropertyRepository(tx, orgId);
    const engine = new DrizzleBookingEngineRepository(tx, orgId, deps.crypto);
    const guides = new DrizzleGuideRepository(tx, orgId);
    const made: Made[] = [];
    for (const [i, l] of SAMPLE_LISTINGS.entries()) {
      const spec: PropertyInput = {
        title: l.title,
        kind: l.kind,
        currency: "EUR",
        timezone: SAMPLE_ZONE,
        address: { street: l.address, postcode: l.zip, city: l.city, country: l.country },
        sleeps: l.sleeps,
        settings: {
          content: {
            description: l.description,
            amenities: l.amenities,
            photos: samplePhotos(l.palette, i, i === 6 ? 2 : 5),
            bedrooms: l.bedrooms,
            bathrooms: l.bathrooms,
          },
          pricing: {
            markupBps: { airbnb: 0, booking_com: 800, vrbo: 500, expedia: 800 },
            rounding: "unit",
            discounts: { weeklyBps: 800, monthlyBps: 2_000 },
          },
        },
        ...(l.roomTypes
          ? {
              roomTypes: l.roomTypes.map((r) => ({
                title: r.title,
                countOfRooms: r.units.length,
                occAdults: r.sleeps,
                occChildren: 0,
                unitNames: r.units,
              })),
              ratePlans: l.roomTypes.map((r) => ({
                title: "Standard",
                roomTypeTitle: r.title,
                baseRateMinor: r.baseMinor,
                minStay: r.whole ? 2 : 1,
              })),
            }
          : { ratePlans: [{ title: "Standard", baseRateMinor: l.baseMinor, minStay: 2 }] }),
      };
      const created = await createProperty(
        {
          repo,
          clock: deps.clock,
          orgId,
          horizonDays: HORIZON_DAYS,
          webhookCredentials: async () => ({
            token: deps.crypto.randomToken(24),
            secretSealed: await deps.crypto.seal(deps.crypto.randomToken(24)),
          }),
        },
        spec,
      );
      if (!created.ok) throw new Error(created.error.message);
      const c = created.value;
      await repo.setPropertyState(c.property.id, "live");
      // setup is finished by definition: the provisioning sweep must never pick it up
      await repo.saveProvisioning(c.property.id, {
        step: "live",
        refs: {},
        attempts: 0,
        lastError: null,
      });
      await tx.execute(
        sql`update property set settings = settings || jsonb_build_object('lastVerifiedAt', ${hoursAgo(5)}::text, 'lastDrift', 0) where id = ${c.property.id}`,
      );
      await repo.addToGroups(c.property.id, [groups.get(l.group)! as Id]);
      await repo.insertPolicy({
        id: Id.next(),
        propertyId: c.property.id,
        title: "House policy",
        checkInTime: "15:00",
        checkOutTime: "11:00",
        cancellation: { type: "flexible", freeUntilDaysBefore: 5, lateFeePercent: 100 },
      });
      const rooms = c.roomTypes.map((rt) => {
        const drawn = l.roomTypes?.find((r) => r.title === rt.title);
        return {
          roomTypeId: rt.id,
          ratePlanId: c.ratePlans.find((p) => p.roomTypeId === rt.id)!.id,
          unitIds: c.units.filter((u) => u.roomTypeId === rt.id).map((u) => u.id as string),
          baseMinor: drawn?.baseMinor ?? l.baseMinor,
          sleeps: rt.occAdults,
          whole: drawn?.whole === true,
        };
      });
      made.push({ listing: l, propertyId: c.property.id, rooms });
      const whole = rooms.find((r) => r.whole);
      if (whole)
        await writeParts(
          tx,
          orgId,
          whole.roomTypeId,
          rooms
            .filter((r) => r !== whole)
            .map((r) => ({ partId: r.roomTypeId, units: r.unitIds.length })),
          input.userId,
        );
      // every calendar night at its season's price; synced, because there is no channel to sync with
      for (const r of rooms) {
        const cells: Array<{ date: string; rate: number; minStay: number }> = [];
        for (let k = 0; k < HORIZON_DAYS; k++) {
          const d = today.plusDays(k);
          const summer = d.month >= 7 && d.month <= 8;
          cells.push({
            date: d.toString(),
            rate: ownPriceMinor(r.baseMinor, d, rand),
            minStay: r.whole ? 2 : l.kind === "multi_unit" ? 1 : summer ? 4 : 2,
          });
        }
        await tx.execute(
          sql`update rate_day r set values = jsonb_build_object('rate', c.rate, 'minStay', c."minStay", 'stopSell', false, 'closedToArrival', false, 'closedToDeparture', false), sync_state = 'synced', synced_values = r.values
              from jsonb_to_recordset(${JSON.stringify(cells)}::jsonb) as c(date date, rate int, "minStay" int)
              where r.rate_plan_id = ${r.ratePlanId} and r.date = c.date`,
        );
        await tx.execute(
          sql`update rate_day set synced_values = values where rate_plan_id = ${r.ratePlanId}`,
        );
      }
      await engine.saveSettings(c.property.id, {
        enabled: true,
        description: l.description,
        attributes: l.amenities,
        lat: l.lat,
        lng: l.lng,
        guarantee: { kind: "deposit_percent", percentBps: 3_000 },
        taxes: {
          vatBps: 0,
          cityTaxPerPersonNightMinor: l.city === "Lisbon" ? 400 : l.city === "Porto" ? 300 : 200,
          cityTaxMaxNights: 7,
        },
        houseManual: "Quiet hours from 22:00. Please water the plants if it is hot.",
      });
      await engine.saveExtra({
        propertyId: c.property.id,
        name: "Late check-out until 14:00",
        description: "If nobody arrives the same day",
        priceMinor: 3_000,
        per: "stay",
        active: true,
      });
      await engine.saveExtra({
        propertyId: c.property.id,
        name: "Airport pick-up",
        description: "Up to four people with luggage",
        priceMinor: 3_500,
        per: "stay",
        active: true,
      });
      await guides.save(
        c.property.id,
        "en",
        {
          published: i !== 6,
          sections: [
            {
              kind: "wifi",
              body: "The router is behind the television.",
              fields: { name: `${l.title.split(" ")[0]!}-guest`, password: SAMPLE_WIFI },
              sensitive: true,
            },
            {
              kind: "arrival",
              body: `The lockbox is to the right of the door at ${l.address}. The key turns twice.`,
              sensitive: true,
            },
            { kind: "departure", body: "Leave the keys in the lockbox and close the windows." },
            ...(l.amenities.includes("Free parking")
              ? [{ kind: "parking" as const, body: "One free space in front of the house." }]
              : []),
            {
              kind: "house_rules",
              body: "No smoking indoors, no parties, quiet from 22:00 to 8:00.",
            },
            {
              kind: "local_tips",
              body: "For breakfast, the bakery on the corner opens at 7:30. Ask for a pastel de nata still warm.",
            },
            { kind: "emergency", body: "112 for emergencies. Our phone is on the fridge." },
          ],
        },
        input.userId,
      );
    }

    // ---- channels ------------------------------------------------------------------------------
    for (const m of made) {
      const codes = [
        "AirBNB",
        ...(m.listing.title === NOT_ON_BOOKING ? [] : ["BookingCom"]),
        ...(m.listing.sleeps >= 4 ? ["VRBO"] : []),
      ];
      for (const code of codes) {
        const connectionId = Id.next();
        const broken = m.listing.title === NEGLECTED && code === "BookingCom";
        await tx.insert(schema.channelConnection).values({
          id: connectionId,
          orgId,
          propertyId: m.propertyId,
          adapterCode: code,
          state: broken ? "error" : "active",
          isActive: !broken,
          readiness: {
            ready: !broken,
            issues: broken ? ["Booking.com asks you to sign in again"] : [],
          },
          lastError: broken ? "Booking.com asks you to sign in again" : null,
          lastPushAt: hoursAgo(broken ? 31 : 0.2),
        });
        for (const [k, r] of m.rooms.entries())
          await tx.insert(schema.channelMapping).values({
            id: Id.next(),
            orgId,
            connectionId,
            ratePlanId: r.ratePlanId,
            otaRoomCode: String(48_000_000 + Math.floor(rand() * 900_000) + k),
            otaRateCode: "standard",
          });
      }
      await tx.insert(schema.channelConnection).values({
        id: Id.next(),
        orgId,
        propertyId: m.propertyId,
        adapterCode: "direct",
        state: "active",
        isActive: true,
        readiness: { ready: true, issues: [] },
      });
    }

    // ---- stays ---------------------------------------------------------------------------------
    const drawn: Drawn[] = [];
    // a party has the whole guesthouse for a weekend: nobody else is there
    const party = partyWeekend(today);
    for (const m of made) {
      const luck = 0.9 + rand() * 0.25;
      const whole = m.rooms.find((r) => r.whole);
      if (whole)
        drawn.push({
          ...party,
          propertyId: m.propertyId,
          listing: m.listing,
          roomTypeId: whole.roomTypeId,
          ratePlanId: whole.ratePlanId,
          unitId: whole.unitIds[0]!,
          nightly: Object.fromEntries(
            [0, 1].map((n) => {
              const night = party.arrival.plusDays(n);
              return [night.toString(), soldMinor(whole.baseMinor, night, rand)];
            }),
          ),
          channel: CHANNELS.at(-1)!,
          guest: PARTY_HOST,
          bookedOn: today.minusDays(9),
          cancelled: false,
          adults: 12,
          children: 2,
        });
      for (const r of m.rooms)
        for (const unitId of r.whole ? [] : r.unitIds) {
          let d = today.minusDays(history);
          const end = today.plusDays(future);
          while (d.isBefore(end)) {
            const ahead = today.daysUntil(d);
            // walk forward: either the night starts a stay, or it stays empty
            if (rand() > pace(ahead) * luck * 0.62) {
              d = d.plusDays(1);
              continue;
            }
            const longStay = rand() < 0.05;
            const nights = longStay
              ? 9 + Math.floor(rand() * 12)
              : 2 + Math.floor(rand() ** 1.6 * 5);
            let departure = d.plusDays(nights);
            if (whole && d.isBefore(party.departure) && party.arrival.isBefore(departure)) {
              if (!d.isBefore(party.arrival)) {
                d = party.departure;
                continue;
              }
              departure = party.arrival;
            }
            const lead = Math.min(
              170,
              2 + Math.floor(rand() ** 2.2 * 95) + (ahead > 0 ? ahead : 0),
            );
            const bookedOn = d.minusDays(lead);
            const roll = rand() * 100;
            let acc = 0;
            const from = CHANNELS.find((c) => (acc += c.share) > roll) ?? CHANNELS[0]!;
            const channel =
              from.name === "Booking.com" && m.listing.title === NOT_ON_BOOKING
                ? CHANNELS[0]!
                : from;
            const nightly: Record<string, number> = {};
            for (let n = d; n.isBefore(departure); n = n.plusDays(1))
              nightly[n.toString()] = Math.round(
                (soldMinor(r.baseMinor, n, rand) * (10_000 + channel.markupBps)) / 10_000,
              );
            drawn.push({
              propertyId: m.propertyId,
              listing: m.listing,
              roomTypeId: r.roomTypeId,
              ratePlanId: r.ratePlanId,
              unitId,
              arrival: d,
              departure,
              nightly,
              channel,
              bookedOn: today.isBefore(bookedOn) ? today : bookedOn,
              cancelled: false,
              adults: Math.min(r.sleeps, 1 + Math.floor(rand() * r.sleeps)),
              children: r.sleeps > 3 && rand() < 0.3 ? 1 + Math.floor(rand() * 2) : 0,
            });
            // most units turn over the same day or the next; a few leave a lone night behind
            const gap = rand();
            d = departure.plusDays(gap < 0.55 ? 0 : gap < 0.8 ? 1 : 2 + Math.floor(rand() * 3));
          }
        }
      // two cancellations per listing, which hold no night
      for (let k = 0; k < 2; k++) {
        const r = pick(
          m.rooms.filter((x) => !x.whole),
          rand(),
        );
        const arrival = today.plusDays(Math.floor(rand() * 60) - 20);
        const nights = 2 + Math.floor(rand() * 4);
        const nightly: Record<string, number> = {};
        for (let n = 0; n < nights; n++)
          nightly[arrival.plusDays(n).toString()] = soldMinor(
            r.baseMinor,
            arrival.plusDays(n),
            rand,
          );
        drawn.push({
          propertyId: m.propertyId,
          listing: m.listing,
          roomTypeId: r.roomTypeId,
          ratePlanId: r.ratePlanId,
          unitId: r.unitIds[0]!,
          arrival,
          departure: arrival.plusDays(nights),
          nightly,
          channel: CHANNELS[m.listing.title === NOT_ON_BOOKING ? 0 : k]!,
          bookedOn: arrival.minusDays(30),
          cancelled: true,
          adults: 2,
          children: 0,
        });
      }
    }
    drawn.push(changedTheirMind(made[3]!, today));
    const absent = neverCame(drawn, today, (s) => s.listing.title !== NOT_ON_BOOKING);
    if (absent)
      Object.assign(absent, {
        never: true,
        channel: CHANNELS.find((c) => c.name === BOOKING_COM)!,
      } satisfies Partial<Stay>);
    const stays: Stay[] = whoStays(drawn, seed + 1);
    const unwanted = comesAgain(stays, today);
    if (unwanted) unwanted.again.guest = unwanted.before.guest;
    const bookings = await insertStays(tx, deps, orgId, stays, today, nowMs, rand);
    missed = bookings.find((b) => b.stay.never);
    await sampleGuestMoney(tx, orgId, bookings, { today, nowMs, rand });
    await sampleCards(tx, orgId, bookings, { today, nowMs, by: input.userId });
    await sampleForms(tx, deps, orgId, { userId: input.userId, today, filledIn: hoursAgo(20) });
    await sampleRegulars(tx, deps.crypto, orgId, bookings, {
      ...{ by: input.userId, today, barred: unwanted?.before.guest ?? null },
    });

    // availability = rooms minus booked nights. Counted here, not by the database: it would look
    // through the nights of every account for each of ours.
    const sold = new Map<string, { room: string; night: string; n: number }>();
    for (const { roomTypeId: room, nightly, cancelled } of stays)
      for (const night of cancelled ? [] : Object.keys(nightly)) {
        const seen = sold.get(`${room}|${night}`) ?? { room, night, n: 0 };
        sold.set(`${room}|${night}`, { ...seen, n: seen.n + 1 });
      }
    await tx.execute(sql`
      update availability_day a set available = rt.count_of_rooms, synced_available = rt.count_of_rooms,
        sync_state = 'synced', updated_by = 'sample'
      from room_type rt where a.org_id = ${orgId} and rt.id = a.room_type_id`);
    await tx.execute(sql`
      update availability_day a set available = greatest(0, a.available - x.n), synced_available = greatest(0, a.available - x.n)
      from jsonb_to_recordset(${JSON.stringify([...sold.values()])}::jsonb) as x(room uuid, night date, n int)
      where a.room_type_id = x.room and a.date = x.night`);

    // a house that is sold whole and by the room counts both ways at once
    for (const m of made)
      for (const r of m.rooms.filter((x) => x.whole)) {
        await recountAhead(tx, orgId, r.roomTypeId, today.toString(), nowMs);
        await tx.execute(
          sql`update availability_day set synced_available = available, sync_state = 'synced' where property_id = ${m.propertyId}`,
        );
      }

    const forgotten = made.find((m) => m.listing.title === NEGLECTED)!;
    await sampleOversights(tx, forgotten.rooms[0]!, today);

    // ---- people who look after the places ------------------------------------------------------
    const ops = new DrizzleOperationsRepository(tx, orgId);
    const crewIds: Record<string, string> = {};
    for (const [name, area] of [
      ["Lisbon team", "Lisbon"],
      ["Porto team", "Porto"],
      ["Algarve team", "Algarve"],
    ] as const) {
      const id = Id.next();
      crewIds[area] = id;
      await ops.insertCrew({ id, name, serviceArea: area });
      await ops.addCrewMember(id, input.userId, "lead");
    }
    await ops.insertChecklist({
      id: Id.next(),
      name: "Changeover",
      taskType: "changeover",
      items: [...SAMPLE_CHECKLIST],
    });
    for (const m of made)
      await ops.replan(
        m.propertyId,
        today.minusDays(7).toString(),
        today.plusDays(Math.min(PLAN_WINDOW_DAYS, future)).toString(),
        { checkInTime: "15:00", checkOutTime: "11:00" },
      );
    await tx.execute(
      sql`update turnover_task set state = 'done', assignee_id = ${input.userId}, done_at = date + time '13:20', started_at = date + time '11:15', duration_actual_minutes = 125 where org_id = ${orgId} and date < ${today.toString()}`,
    );
    await tx.execute(
      sql`update turnover_task set state = 'assigned', assignee_id = ${input.userId} where org_id = ${orgId} and date >= ${today.toString()} and date <= ${today.plusDays(2).toString()} and abs(hashtext(id::text)) % 5 < 3`,
    );
    const byTitle = new Map(made.map((m) => [m.listing.title, m]));
    for (const issue of SAMPLE_ISSUES) {
      const m = byTitle.get(issue.listing)!;
      const id = Id.next();
      await ops.insertIssue({
        id,
        propertyId: m.propertyId,
        unitId: m.rooms[0]!.unitIds[0]!,
        reportedBy: input.userId,
        reportedVia: issue.via,
        severity: issue.severity,
        category: issue.category,
        description: issue.description,
      });
      await new DrizzleMaintenanceRepository(tx).change(id, {
        state: issue.state,
        ...(issue.vendor ? { vendor: issue.vendor } : {}),
        ...(issue.costMinor ? { costMinor: issue.costMinor } : {}),
      });
    }

    // ---- owners --------------------------------------------------------------------------------
    const owners = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
    for (const o of SAMPLE_OWNERS) {
      const { id } = await owners.createOwner({
        type: o.type,
        name: o.name,
        email: `${o.name
          .toLowerCase()
          .normalize("NFD")
          .replace(/[^a-z]+/g, ".")
          .replace(/^\.|\.$/g, "")}@owners.example`,
        phone: "+351 900 000 000",
        address: { city: "Lisbon", country: "PT" },
        taxId: null,
        locale: o.locale,
        notes: null,
      });
      await owners.setPayoutDetails(id, "PT50000201231234567890154");
      for (const title of o.listings) {
        const m = byTitle.get(title)!;
        await owners.saveAgreement({
          ownerId: id,
          propertyId: m.propertyId,
          unitIds: null,
          model: { kind: "commission_pct", rateBps: o.rateBps },
          commissionBasis: "net_of_ota_commission",
          deductibles: { maintenance: { kind: "at_cost" }, linen: { kind: "at_cost" } },
          cleaningFees: { kind: "kept" },
          ownerStays: { kind: "free" },
          ownerStayAllowanceNights: 21,
          payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 5_000, holdBackBps: 0 },
          vat: { onFee: true, rateBps: 2_300 },
          currency: "EUR",
          effectiveFrom: today.minusDays(400).toString(),
          effectiveTo: null,
          createdBy: input.userId,
        });
      }
    }
    for (const e of SAMPLE_EXPENSES) {
      const m = byTitle.get(e.listing)!;
      const id = await owners.createExpense({
        propertyId: m.propertyId,
        unitId: null,
        date: today.minusDays(e.daysAgo).toString(),
        category: e.category,
        vendor: e.vendor,
        description: e.description,
        amountMinor: e.amountMinor,
        currency: "EUR",
        receiptRef: null,
        rebillable: true,
        rebillReason: null,
        submittedBy: input.userId,
      });
      if (e.approved)
        await tx.execute(
          sql`update owner_expense set state = 'approved', approved_by = ${input.userId}, approved_at = now() where id = ${id}`,
        );
    }

    // ---- conversations and reviews -------------------------------------------------------------
    const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
    const live = bookings.filter((b) => !b.stay.cancelled && !b.stay.never);
    const isDirect = (b: (typeof live)[number]) => b.stay.channel.name === "direct";
    const used = new Set<string>();
    const pools = {
      in_house: live.filter(
        (b) => !b.stay.arrival.isAfter(today) && b.stay.departure.isAfter(today),
      ),
      arrives_soon: live.filter((b) => {
        const n = today.daysUntil(b.stay.arrival);
        return n >= 1 && n <= 6;
      }),
      arrives_later: live.filter((b) => {
        const n = today.daysUntil(b.stay.arrival);
        return n >= 7 && n <= 60;
      }),
      departed: live.filter((b) => {
        const n = b.stay.departure.daysUntil(today);
        return n >= 0 && n <= 6;
      }),
      inquiry: [] as typeof live,
    };
    let threads = 0;
    for (const [i, c] of SAMPLE_CONVERSATIONS.entries()) {
      const want = c.provider === "direct";
      const b =
        pools[c.stay].find((x) => !used.has(x.id) && isDirect(x) === want) ??
        pools[c.stay].find((x) => !used.has(x.id));
      if (!b && c.stay !== "inquiry") continue;
      if (b) used.add(b.id);
      const provider = b
        ? b.stay.channel.name === "direct"
          ? "direct"
          : b.stay.channel.name
        : "Airbnb";
      const { threadId } = await messaging.upsertFromProvider(
        b?.stay.propertyId ?? made[i % made.length]!.propertyId,
        {
          id: `sample:${orgId.slice(-6)}:${String(i)}`,
          provider,
          ...(b ? { bookingId: b.channexBookingId } : {}),
          kind: b ? "booking" : "inquiry",
          state: "open",
          guestName: b ? `${b.stay.guest.name} ${b.stay.guest.surname}` : "Rosa",
          guestLanguage: b?.stay.guest.language ?? "en",
          updatedAt: hoursAgo(c.turns.at(-1)!.hoursAgo),
          messages: c.turns.map((t, k) => ({
            id: `sample:${orgId.slice(-6)}:${String(i)}:${String(k)}`,
            direction: t.from === "guest" ? "inbound" : "outbound",
            authorType: t.from === "guest" ? "guest" : "staff",
            body: t.body,
            sentAt: hoursAgo(t.hoursAgo),
            ...(t.photo
              ? {
                  attachments: [
                    {
                      id: t.photo,
                      filename: t.photo.split("/").at(-1)!,
                      contentType: "image/webp",
                    },
                  ],
                }
              : {}),
          })),
        },
        nowIso,
      );
      if (c.turns.at(-1)!.from === "host") await messaging.markRead(threadId);
      threads++;
    }
    const past = live.filter((b) => b.stay.departure.isBefore(today.minusDays(2)));
    for (const [i, r] of SAMPLE_REVIEWS.entries()) {
      const b = past.length > 0 ? past[(i * 7) % past.length]! : null;
      if (!b) break;
      const at = new Date(nowMs - (3 + i * 6) * DAY).toISOString();
      await messaging.upsertReview(
        b.stay.propertyId,
        {
          id: `sample-review:${orgId.slice(-6)}:${String(i)}`,
          bookingId: b.channexBookingId,
          rating: r.rating,
          text: r.body,
          ota: r.ota === "booking_com" ? "Booking.com" : r.ota === "vrbo" ? "Vrbo" : "Airbnb",
          insertedAt: at,
          receivedAt: at,
          guestName: b.stay.guest.name,
          canRespond: true,
          ...(r.reply ? { response: r.reply } : {}),
        },
        nowIso,
      );
    }
    for (const m of made) listings.push({ propertyId: m.propertyId, ...m.listing });
    return { properties: made.length, bookings: bookings.length, threads };
  });
  if (missed) await sampleNoShow(deps, orgId, missed, input.userId);
  await samplePriceRules(deps, orgId, listings, input.userId);

  // the dashboards read rollups, exactly as they do for a real portfolio
  await nightlyRollups(deps, orgId, { pastDays: history + 5, futureDays: future + 5 });
  await computeAlerts(deps, orgId);
  await insertStatements(deps, orgId, input.userId, today);
  deps.log.info({ orgId, ...counts }, "sample.workspace.created");
  return { orgId, slug, ...counts };
}

/**
 * Three months of owner statements, made by the real generator: the two older ones were sent and
 * paid, last month's waits as a draft, which is where a manager's month actually starts.
 */
async function insertStatements(
  deps: SampleDeps,
  orgId: string,
  userId: string,
  today: LocalDate,
): Promise<void> {
  const owner = { ...deps, mailer: { send: async () => {} }, payouts: samplePayouts, appUrl: "" };
  const keys = await asSystem(deps.db, orgId, (tx) =>
    new DrizzleOwnerRepository(tx, orgId, deps.crypto).agreementKeysActive({
      from: today.minusDays(60).toString(),
      to: today.toString(),
    }),
  );
  const thisMonth = LocalDate.parse(`${today.toString().slice(0, 7)}-01`);
  for (const back of [3, 2, 1]) {
    let from = thisMonth;
    for (let i = 0; i < back; i++) from = firstOfPreviousMonth(from);
    const to = firstOfNextMonth(from);
    for (const k of keys) {
      const made = await generateStatement(owner, orgId, k.agreementKey, {
        from: from.toString(),
        to: to.toString(),
      });
      if (!made || back === 1) continue;
      await asSystem(deps.db, orgId, (tx) =>
        new DrizzleOwnerRepository(tx, orgId, deps.crypto).approve(made.id, userId),
      );
      await sendStatement(owner, orgId, made.id);
      const payout = await asSystem(deps.db, orgId, (tx) =>
        initiatePayout(tx, orgId, deps.crypto, {
          statementId: made.id,
          method: "manual",
          initiatedBy: userId,
          reference: `SEPA ${from.toString().slice(0, 7)}`,
          providerKind: "sample",
        }).catch(() => null),
      );
      if (payout) await executePayout(owner, orgId, payout.payoutId);
    }
  }
  // sent and paid in the first days of the month after, not all of them the minute this ran
  await asSystem(deps.db, orgId, async (tx) => {
    await tx.execute(
      sql`update owner_statement set generated_at = period_to + interval '1 day 8 hours', approved_at = period_to + interval '2 days 9 hours', sent_at = period_to + interval '2 days 9 hours', paid_at = period_to + interval '4 days 10 hours' where state = 'paid'`,
    );
    await tx.execute(
      sql`update owner_payout p set created_at = st.period_to + interval '2 days 10 hours', paid_at = st.period_to + interval '4 days 10 hours' from owner_statement st where st.id = p.statement_id and p.state = 'paid'`,
    );
  });
}

const firstOfPreviousMonth = (d: LocalDate): LocalDate =>
  LocalDate.parse(`${d.minusDays(1).toString().slice(0, 7)}-01`);
const firstOfNextMonth = (d: LocalDate): LocalDate =>
  LocalDate.parse(`${d.plusDays(32).toString().slice(0, 7)}-01`);

/** Booked on the own site, paid the first part by bank transfer, and cancelled while it was free. */
function changedTheirMind(m: Made, today: LocalDate): Stay {
  const r = m.rooms[0]!;
  const arrival = today.plusDays(23);
  return {
    propertyId: m.propertyId,
    listing: m.listing,
    roomTypeId: r.roomTypeId,
    ratePlanId: r.ratePlanId,
    unitId: r.unitIds[0]!,
    arrival,
    departure: arrival.plusDays(4),
    nightly: Object.fromEntries(
      [0, 1, 2, 3].map((n) => [arrival.plusDays(n).toString(), r.baseMinor]),
    ),
    channel: CHANNELS.at(-1)!,
    guest: CHANGED_MIND,
    bookedOn: today.minusDays(20),
    cancelled: true,
    adults: 2,
    children: 0,
  };
}

/** Bookings, their revision, room, nights and guest, in bulk: a few statements, not thousands. */
async function insertStays(
  tx: Tx,
  deps: SampleDeps,
  orgId: string,
  stays: Stay[],
  today: LocalDate,
  nowMs: number,
  rand: () => number,
): Promise<SeededBooking[]> {
  const guests: Array<typeof schema.guest.$inferInsert> = [];
  const bookings: Array<typeof schema.booking.$inferInsert> = [];
  const revisions: Array<typeof schema.bookingRevision.$inferInsert> = [];
  const rooms: Array<typeof schema.bookingRoom.$inferInsert> = [];
  const nights: Array<typeof schema.bookingRoomDay.$inferInsert> = [];
  const visits: Array<typeof schema.stayState.$inferInsert> = [];
  const out: SeededBooking[] = [];
  const sealed = new Map<string, Promise<string>>();
  /** Many share a first name or a surname: seal each once. */
  const seal = (v: string): Promise<string> => {
    const hit = sealed.get(v) ?? deps.crypto.seal(v);
    sealed.set(v, hit);
    return hit;
  };
  const reach = contacts();
  for (const [i, s] of stays.entries()) {
    const id = Id.next();
    const guestId = Id.next();
    const direct = s.channel.name === "direct";
    const channexBookingId = direct ? `direct:${id}` : Id.next();
    const total = Object.values(s.nightly).reduce((a, b) => a + b, 0) + s.listing.cleaningMinor;
    const minute = Math.floor(rand() * 60 * 13) + 8 * 60;
    let insertedMs = Date.parse(`${s.bookedOn.toString()}T00:00:00Z`) + minute * 60_000;
    if (insertedMs > nowMs) insertedMs = nowMs - Math.floor(rand() * 5 * 3_600_000);
    const insertedAt = new Date(insertedMs).toISOString();
    const { lent, ...contact } = reach(s.guest, s.channel.name, i);
    const told = sampleTold(
      {
        ...{ channel: s.channel, bookedOn: s.bookedOn, arrival: s.arrival, totalMinor: total },
        ...{ language: s.guest.language, country: s.guest.country, children: s.children },
        guesthouse: s.listing.kind === "multi_unit",
      },
      i,
    );
    const rev: BookingRevisionPayload = {
      revisionId: Id.next(),
      bookingId: channexBookingId,
      systemId: `sample:${id}:1`,
      propertyId: s.propertyId,
      status: s.cancelled ? "cancelled" : "new",
      arrivalDate: s.arrival.toString(),
      departureDate: s.departure.toString(),
      currency: "EUR",
      amount: total,
      otaName: s.channel.name,
      otaReservationCode:
        s.channel.name === "Airbnb"
          ? `HM${id.slice(-8).toUpperCase()}`
          : s.channel.name === "direct"
            ? `OB-${id.slice(-6).toUpperCase()}`
            : String(4_000_000_000 + Math.floor(rand() * 900_000_000)),
      insertedAt,
      rooms: [
        {
          roomTypeId: s.roomTypeId,
          ratePlanId: s.ratePlanId,
          checkinDate: s.arrival.toString(),
          checkoutDate: s.departure.toString(),
          days: s.nightly,
          occupancy: { adults: s.adults, children: s.children, infants: 0 },
          guests: [{ name: s.guest.name, surname: s.guest.surname }],
          ...(told.terms ? { meta: told.terms } : {}),
        },
      ],
      customer: {
        name: s.guest.name,
        surname: s.guest.surname,
        ...contact,
        country: s.guest.country,
        language: s.guest.language,
        ...told.home,
      },
      ...(told.arrivalHour ? { arrivalHour: told.arrivalHour } : {}),
      ...(told.wishes ? { wishes: told.wishes } : {}),
      services: [
        {
          name: "Cleaning fee",
          amount: s.listing.cleaningMinor,
          isInclusive: true,
          type: "cleaning",
        },
      ],
      taxes: [],
      ...(s.channel.commissionBps > 0
        ? { otaCommission: Math.round((total * s.channel.commissionBps) / 10_000) }
        : {}),
      paymentCollect: s.channel.collect,
      paymentType: s.channel.collect === "ota" ? "bank_transfer" : "credit_card",
      raw: null,
    };
    const { address, company } = rev.customer;
    const p = projectRevision(rev, id);
    guests.push({
      id: guestId,
      orgId,
      propertyId: s.propertyId,
      ...(await sampleGuestRow({ orgId, crypto: deps.crypto }, rev.customer, {
        ...{ channel: s.channel.name, lent },
      })),
      createdAt: insertedAt,
    });
    bookings.push({
      id,
      orgId,
      propertyId: s.propertyId,
      channexBookingId,
      otaReservationCode: p.otaReservationCode,
      otaName: p.otaName,
      status: p.status,
      arrivalDate: p.arrivalDate,
      departureDate: p.departureDate,
      currency: "EUR",
      totalAmountMinor: p.totalAmountMinor,
      otaCommissionMinor: p.otaCommissionMinor,
      paymentCollect: p.paymentCollect,
      paymentType: p.paymentType,
      guestId,
      arrivalHour: p.arrivalHour ?? null,
      wishesEnc: p.wishes?.length ? await seal(JSON.stringify(p.wishes)) : null,
      addressEnc: address || company ? await seal(JSON.stringify({ address, company })) : null,
      mappingState: "mapped",
      lastRevisionId: rev.revisionId,
      lastRevisionInsertedAt: insertedAt,
      lastSystemId: rev.systemId,
      ackedAt: insertedAt,
      createdAt: insertedAt,
      updatedAt: insertedAt,
    });
    revisions.push({
      id: Id.next(),
      orgId,
      bookingId: id,
      channexRevisionId: rev.revisionId,
      systemId: rev.systemId,
      revisionType: rev.status,
      normalised: withoutGuest(rev),
      diffFromPrevious: null,
      insertedAt,
      receivedAt: insertedAt,
      appliedAt: insertedAt,
      ackedAt: insertedAt,
    });
    const roomId = Id.next();
    rooms.push({
      id: roomId,
      orgId,
      bookingId: id,
      roomTypeId: s.roomTypeId,
      ratePlanId: s.ratePlanId,
      checkinDate: p.arrivalDate,
      checkoutDate: p.departureDate,
      occupancy: { adults: s.adults, children: s.children, infants: 0 },
      guestNames: [{ name: s.guest.name, surname: s.guest.surname }],
      amountMinor: Object.values(s.nightly).reduce((a, b) => a + b, 0),
      assignedUnitId: s.cancelled ? null : s.unitId,
      createdAt: insertedAt,
    });
    for (const [date, amountMinor] of Object.entries(s.nightly))
      nights.push({
        orgId,
        bookingRoomId: roomId,
        propertyId: s.propertyId,
        roomTypeId: s.roomTypeId,
        date,
        amountMinor,
        status: s.cancelled ? "cancelled" : "confirmed",
      });
    // whoever came on an earlier day was checked in, and out again; today is for whoever tries this
    if (!s.cancelled && !s.never && s.arrival.isBefore(today)) {
      const left = s.departure.isBefore(today);
      const at = (day: LocalDate, hhmm: string, spreadMin: number) =>
        new Date(
          localToInstant(day.toString(), hhmm, SAMPLE_ZONE) + ((i * 37) % spreadMin) * 60_000,
        ).toISOString();
      visits.push({
        orgId,
        bookingRoomId: roomId,
        bookingId: id,
        state: left ? "checked_out" : "checked_in",
        checkedInAt: at(s.arrival, "15:00", 330),
        ...(left ? { checkedOutAt: at(s.departure, "09:10", 110) } : {}),
      });
    }
    out.push({
      ...{ id, guestId, roomId, channexBookingId },
      ...{ stay: s, totalMinor: total, bookedAt: insertedAt },
    });
  }
  await chunked(guests, 200, (x) => tx.insert(schema.guest).values(x));
  await chunked(bookings, 200, (x) => tx.insert(schema.booking).values(x));
  await chunked(revisions, 200, (x) => tx.insert(schema.bookingRevision).values(x));
  await chunked(rooms, 200, (x) => tx.insert(schema.bookingRoom).values(x));
  await chunked(nights, 1_000, (x) => tx.insert(schema.bookingRoomDay).values(x));
  await chunked(visits, 500, (x) => tx.insert(schema.stayState).values(x));
  return out;
}
