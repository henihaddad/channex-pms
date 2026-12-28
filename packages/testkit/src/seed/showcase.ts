import { FakeProvider } from "@pms/connectivity";
import {
  bookingReference,
  channelKey,
  FakeClock,
  FakeLockProvider,
  FakePaymentProvider,
  Id,
  IdentityService,
  LocalDate,
  projectRevision,
  diffProjection,
  type BookingRevisionPayload,
  type GuideSection,
  type GuideSectionKind,
  type OtaChannel,
} from "@pms/core";
import {
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleGuideRepository,
  DrizzleIdentityRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  rawRows,
  saveCombinedParts,
  schema,
  sql,
  withTenant,
  type Db,
  type Tx,
} from "@pms/db";
import {
  computeAlerts,
  enableDirectChannel,
  generateDueStatements,
  nightlyRollups,
  recomputeAvailability,
  runAutopilot,
} from "@pms/jobs";
import {
  argon2Hasher,
  createCrypto,
  createLogger,
  DEV_MASTER_KEY,
  totpVerifier,
} from "@pms/runtime";
import {
  SHOWCASE_GUEST_COUNT,
  showcaseGuest,
  SHOWCASE_GUIDE,
  SHOWCASE_PROPERTIES,
  SHOWCASE_REVIEWS,
  SHOWCASE_TEAM,
  SHOWCASE_THREADS,
  type ShowcaseProperty,
} from "./showcase-data.js";
import type { Kit, Listing, MadeBooking } from "./showcase-kit.js";
import {
  recount,
  seedPaymentLinks,
  seedPayments,
  seedQuotes,
  SHOWCASE_TAXES,
} from "./showcase-money.js";
import { ownerDeps, seedStatements } from "./showcase-owners.js";
import {
  pagesToTry,
  seedAirbnbRequests,
  seedCalendarLink,
  seedOwnerPortal,
  seedPriceHistory,
  seedStays,
} from "./showcase-stays.js";
import { seedPast } from "./showcase-past.js";
import { hireCleaners, suggestPrices, switchEverythingOn } from "./showcase-switches.js";

/**
 * The showcase portfolio: ten invented listings in Portugal with a year of prices, months of
 * bookings, conversations, reviews, cleaners and owners, and every feature a host can switch on
 * switched on. For screenshots, demos and design review; it writes to whatever database it is
 * given and calls nothing outside it. Every number comes from one seed, so two runs with the
 * same clock draw the same calendar.
 */

export const SHOWCASE_PASSWORD = "showcase-password";

export interface ShowcaseSeed {
  orgId: string;
  slug: string;
  owner: { id: string; email: string };
  team: Record<string, { id: string; email: string }>;
  propertyIds: Record<string, string>;
  bookings: number;
  /** Pages outside the console: the booking site, and what a guest, a payer, a cleaner and an owner get. */
  pages: Record<"bookingSite" | "guest" | "offer" | "payment" | "cleaner" | "owner", string | null>;
}

/** Mulberry32: a small deterministic generator, so a screenshot taken twice matches. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Portugal's year, as a share of the base price in basis points, January first. */
const MONTH_BPS = [7800, 8000, 8800, 10000, 11000, 12500, 15000, 16000, 12500, 10200, 8200, 9400];

function nightPrice(spec: ShowcaseProperty, factor: number, d: LocalDate): number {
  const month = MONTH_BPS[d.month - 1] ?? 10_000;
  const base = Math.round((spec.baseMinor * factor * month) / 10_000);
  const weekend = d.dayOfWeek === 5 || d.dayOfWeek === 6 ? spec.weekendMinor : 0;
  const newYear = (d.month === 12 && d.day >= 29) || (d.month === 1 && d.day <= 1) ? 2500 : 0;
  // whole euros: nobody prices a night at 137.62
  return Math.round((base + weekend + newYear) / 100) * 100;
}

/** A drawn picture for a listing: no photograph, no licence to clear, and it never 404s. */
export function scenePhoto(scene: ShowcaseProperty["scene"], variant: number): string {
  const palettes: Record<ShowcaseProperty["scene"], string[][]> = {
    city: [
      ["#f6d7b0", "#e8a87c", "#c8553d", "#7a2e2e"],
      ["#cfe3ee", "#8fb8cf", "#d98c5f", "#5b3a4a"],
      ["#2b3a55", "#4c5f85", "#e2a76f", "#1b2338"],
    ],
    coast: [
      ["#cdeaf2", "#7fc3d8", "#f2e2bf", "#2f7f95"],
      ["#fbe3c5", "#f0a679", "#f7efd9", "#3b7c8c"],
      ["#b9dce8", "#5aa9c2", "#efe1c0", "#1f5f74"],
    ],
    forest: [
      ["#dfe8d6", "#9bb58a", "#5f7f52", "#2f4a30"],
      ["#f1e4cf", "#c7a97b", "#6f8a57", "#36492c"],
      ["#cbd8d2", "#7f9c90", "#4f6e5c", "#22382e"],
    ],
    cliff: [
      ["#cfe8f5", "#6db3d3", "#d9a066", "#9c5a34"],
      ["#ffe2c2", "#f29f67", "#c97b4a", "#2c6e8a"],
      ["#bcdcec", "#4a97bd", "#e0b07c", "#7d4a2d"],
    ],
  };
  const [sky, mid, warm, deep] = palettes[scene][variant % 3]!;
  const shapes =
    scene === "city"
      ? Array.from({ length: 9 }, (_, i) => {
          const h = 90 + ((i * 53 + variant * 31) % 110);
          const x = i * 72 - 10;
          return `<rect x="${String(x)}" y="${String(400 - h)}" width="76" height="${String(h)}" fill="${i % 2 ? warm! : deep!}"/><path d="M${String(x)} ${String(400 - h)}l38 -26 38 26z" fill="${mid!}"/>${[
            0, 1, 2,
          ]
            .map(
              (r) =>
                `<rect x="${String(x + 16)}" y="${String(400 - h + 18 + r * 34)}" width="12" height="18" fill="${sky!}"/><rect x="${String(x + 46)}" y="${String(400 - h + 18 + r * 34)}" width="12" height="18" fill="${sky!}"/>`,
            )
            .join("")}`;
        }).join("")
      : scene === "forest"
        ? Array.from({ length: 13 }, (_, i) => {
            const x = i * 52 - 20;
            const h = 120 + ((i * 47 + variant * 29) % 100);
            return `<path d="M${String(x)} 400l34 -${String(h)} 34 ${String(h)}z" fill="${i % 2 ? warm! : deep!}"/>`;
          }).join("")
        : `<path d="M0 270q80 -18 160 0t160 0 160 0 160 0V400H0z" fill="${mid!}"/><path d="M0 310q80 14 160 0t160 0 160 0 160 0V400H0z" fill="${deep!}" opacity=".55"/><path d="M0 400V${scene === "cliff" ? "190h150l40 60 60 20 30 130z" : "340q200 -46 420 60z"}" fill="${warm!}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${sky!}"/><stop offset="1" stop-color="${mid!}"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><circle cx="${String(470 - variant * 130)}" cy="110" r="38" fill="#fff" opacity=".75"/>${shapes}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

const CHANNEL_WEIGHT: Record<string, number> = {
  AirBNB: 48,
  BookingCom: 30,
  Expedia: 9,
  direct: 13,
};
/** The usual mistake: a little less than each channel keeps, so the host pays part of the fee. */
const MARKUP_BPS: Partial<Record<OtaChannel, number>> = {
  airbnb: 1500,
  booking_com: 1200,
  vrbo: 1000,
  expedia: 1000,
};
const COMMISSION_BPS: Record<string, number> = {
  AirBNB: 1550,
  BookingCom: 1500,
  Expedia: 1800,
  direct: 0,
};

export async function seedShowcase(
  db: Db,
  opts: {
    masterKeyHex?: string;
    stamp?: string;
    seed?: number;
    nowIso?: string;
    /** Where the web app runs, for the links in messages. */
    appUrl?: string;
  } = {},
): Promise<ShowcaseSeed> {
  const stamp = opts.stamp ?? "";
  const crypto = createCrypto(opts.masterKeyHex ?? DEV_MASTER_KEY);
  const clock = new FakeClock(opts.nowIso ?? new Date().toISOString());
  const nowIso = clock.now().toString();
  const nowMs = clock.now().epochMilliseconds;
  const today = clock.today("Europe/Lisbon");
  const rand = rng(opts.seed ?? 20260901);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
  const log = createLogger({ level: "silent", service: "showcase" });
  const orgId = Id.next();
  const system = { orgId, actor: { type: "system" as const, id: "showcase" } };
  const mailer = { send: async () => {} };

  // ---- the organisation and its people --------------------------------------------------------
  const people = await withTenant(db, system, async (tx) => {
    const svc = new IdentityService({
      repo: new DrizzleIdentityRepository(tx),
      hasher: argon2Hasher,
      totp: totpVerifier,
      crypto,
      mailer,
      clock,
    });
    const signed = await svc.signUp({
      orgId,
      email: `ana${stamp}@casaatlantico.example`,
      password: SHOWCASE_PASSWORD,
      name: "Ana Martins",
      deviceFingerprint: "showcase",
      organization: {
        name: "Casa Atlântico",
        slug: `casa-atlantico${stamp}`,
        country: "PT",
        defaultCurrency: "EUR",
      },
    });
    if (!signed.ok) throw new Error(signed.error.message);
    const owner = { id: signed.value.user.id, email: signed.value.user.email };
    const team: ShowcaseSeed["team"] = {};
    for (const m of SHOWCASE_TEAM) {
      const inv = await svc.invite({
        orgId,
        email: `${m.email}${stamp}@casaatlantico.example`,
        invitedBy: owner.id,
        locale: "en",
        orgName: "Casa Atlântico",
        grant: {
          roleKey: m.role,
          customRoleId: null,
          overrides: null,
          expiresAt: null,
          scopeType: "organization",
          scopeId: orgId,
        },
      });
      if (!inv.ok) throw new Error(inv.error.message);
      const acc = await svc.acceptInvitation(inv.value.token, {
        name: m.name,
        password: SHOWCASE_PASSWORD,
        deviceFingerprint: "showcase",
      });
      if (!acc.ok) throw new Error(acc.error.message);
      team[m.email] = { id: acc.value.user.id, email: acc.value.user.email };
    }
    return { owner, team };
  });

  // ---- listings, prices, channels, guides -------------------------------------------------------
  const listings: Listing[] = [];
  for (const spec of SHOWCASE_PROPERTIES)
    listings.push(
      await asSystem(db, orgId, (tx) =>
        createListing(tx, orgId, spec, today, people.owner.id, crypto, nowIso),
      ),
    );

  await asSystem(db, orgId, async (tx) => {
    const lisbon = Id.next();
    const coast = Id.next();
    await tx.insert(schema.propertyGroup).values([
      { id: lisbon, orgId, name: "Lisbon", kind: "city" },
      { id: coast, orgId, name: "Coast", kind: "portfolio" },
    ]);
    await tx.insert(schema.propertyGroupMembership).values(
      listings.map((l) => ({
        orgId,
        groupId: l.spec.city === "Lisbon" ? lisbon : coast,
        propertyId: l.id,
      })),
    );
  });

  // ---- bookings: the last five months and the next six ------------------------------------------
  const made: MadeBooking[] = [];
  const first = today.minusDays(150);
  for (const l of listings) {
    const batch: MadeBooking[] = [];
    // a floor of a house is not free while somebody has the whole house
    const whole = listings.find((x) => x.spec.key === l.spec.partOf)?.id;
    const taken = new Set(
      made
        .filter((b) => b.propertyId === whole && !b.cancelled)
        .flatMap((b) => Object.keys(b.nightly)),
    );
    for (const rt of l.roomTypes) {
      for (let unit = 0; unit < rt.count; unit++) {
        let d = first.plusDays(between(0, 3));
        while (d.isBefore(today.plusDays(185))) {
          const ahead = today.daysUntil(d);
          // full behind us and in the coming fortnight, thinning out the further we look
          const fill = ahead <= 0 ? 1 : ahead <= 14 ? 0.95 : Math.max(0.12, 1 - (ahead - 14) / 150);
          if (rand() > l.spec.demand * fill) {
            d = d.plusDays(between(1, ahead > 30 ? 4 : 2));
            continue;
          }
          const nights = Math.min(
            9,
            l.spec.minStay + between(0, l.spec.kind === "multi_unit" ? 2 : 4),
          );
          const departure = d.plusDays(nights);
          const start = d;
          if (
            Array.from({ length: nights }, (_, i) => start.plusDays(i)).some((n) =>
              taken.has(n.toString()),
            )
          ) {
            d = d.plusDays(1);
            continue;
          }
          const lead = ahead > 0 ? ahead + between(1, 40) : between(2, 75);
          const bookedOn = d.minusDays(lead).isAfter(today) ? today : d.minusDays(lead);
          batch.push(
            makeBooking(l, rt, d, departure, bookedOn.isAfter(today) ? today : bookedOn, false, {
              rand,
              pick,
            }),
          );
          // changeovers are sometimes same-day, sometimes leave a night or two nobody can sell
          d = departure.plusDays(rand() < 0.45 ? 0 : between(1, 3));
        }
      }
      // and the ones that did not happen
      for (let i = 0; i < 4; i++) {
        const arrival = first.plusDays(between(5, 230));
        batch.push(
          makeBooking(
            l,
            rt,
            arrival,
            arrival.plusDays(l.spec.minStay + 1),
            arrival.minusDays(between(20, 60)).isAfter(today)
              ? today.minusDays(3)
              : arrival.minusDays(between(20, 60)),
            true,
            { rand, pick },
          ),
        );
      }
    }
    await asSystem(db, orgId, async (tx) => {
      const repo = new DrizzleBookingRepository(tx, orgId, crypto);
      for (const b of batch) await saveBooking(repo, l, b, nowMs);
      for (const rt of l.roomTypes) {
        await recomputeAvailability(
          tx,
          orgId,
          l.id,
          rt.id,
          today.toString(),
          today.plusDays(364).toString(),
          nowMs,
          "showcase",
        );
        await assignUnits(tx, rt.id, rt.unitIds);
      }
    });
    made.push(...batch);
  }

  const kit: Kit = {
    db,
    orgId,
    clock,
    crypto,
    log,
    mailer,
    payments: new FakePaymentProvider(),
    // six digits from the same generator, so that two runs give the same codes
    lock: new FakeLockProvider(rand),
    // the guests and requests of the showcase are the provider's too: a message to them is delivered
    provider: new FakeProvider(undefined, { trusting: true }),
    appUrl: opts.appUrl ?? "http://localhost:3000",
    stamp,
    today,
    nowIso,
    owner: people.owner,
    team: people.team,
    listings,
    made,
  };

  // the villa is sold whole or by the floor (spec 06 §6.7b)
  const villa = listings.find((l) => l.spec.key === "lagos")!;
  const floors = listings.filter((l) => l.spec.partOf === "lagos");
  await asSystem(db, orgId, async (tx) => {
    await saveCombinedParts(
      tx,
      orgId,
      villa.roomTypes[0]!.id,
      floors.map((l) => ({ partId: l.roomTypes[0]!.id, needs: 1 })),
      people.owner.id,
    );
    await recount(kit, tx, [villa, ...floors]);
  });

  // ---- what happens around a stay ---------------------------------------------------------------
  await hireCleaners(kit);
  await seedOperations(db, orgId, listings, today, people, nowIso);
  await switchEverythingOn(kit);
  await bookedWhen(kit);
  await seedPast(kit);
  await seedConversations(db, orgId, crypto, listings, made, today, nowMs, people.owner.id);
  await seedReviews(db, orgId, crypto, made, today, nowMs, rand);
  await seedOwners(db, orgId, crypto, listings, today, people.owner.id);
  await seedOwnerPortal(kit);
  await seedPriceHistory(kit);

  const analytics = { db, clock, crypto, log, mailer };
  await nightlyRollups(analytics, orgId, { pastDays: 150, futureDays: 365 });
  await seedSnapshots(db, orgId, listings, made, today);

  // ---- what everything a host can switch on leads to --------------------------------------------
  await suggestPrices(kit);
  await seedPayments(kit);
  await seedStays(kit);
  await seedAirbnbRequests(kit);
  await seedCalendarLink(kit);
  const offer = await seedQuotes(kit);
  const payment = await seedPaymentLinks(kit);
  await runAutopilot(kit, orgId);

  await calm(kit);
  await computeAlerts(analytics, orgId);
  await seedStatements(kit);
  await generateDueStatements(ownerDeps(kit), orgId);

  await calm(kit);
  await bookedWhen(kit);
  await nightsGoneBy(kit);

  return {
    orgId,
    slug: `casa-atlantico${stamp}`,
    owner: people.owner,
    team: people.team,
    propertyIds: Object.fromEntries(listings.map((l) => [l.spec.key, l.id])),
    bookings: made.length,
    pages: {
      bookingSite: `${kit.appUrl}/book?org=casa-atlantico${stamp}`,
      offer,
      payment,
      ...(await pagesToTry(kit)),
    },
  };
}

/**
 * Everything so far is on the channels, and every message is out: the showcase opens on a calm
 * sync page, and a worker that starts on it finds nothing old to send.
 */
async function calm({ db, orgId, nowIso }: Kit): Promise<void> {
  await asSystem(db, orgId, async (tx) => {
    await tx.execute(
      sql`update rate_day set synced_values = values, sync_state = 'synced', synced_at = ${nowIso}::timestamptz
          where org_id = ${orgId} and sync_state <> 'synced'`,
    );
    await tx.execute(
      sql`update availability_day set synced_available = available, sync_state = 'synced', synced_at = ${nowIso}::timestamptz
          where org_id = ${orgId} and sync_state <> 'synced'`,
    );
    await tx.execute(
      sql`update message set delivery_state = 'sent' where org_id = ${orgId} and delivery_state = 'queued'`,
    );
    await tx.execute(
      sql`update booking_revision set acked_at = ${nowIso}::timestamptz where org_id = ${orgId} and acked_at is null`,
    );
    await tx.execute(
      sql`update booking set acked_at = ${nowIso}::timestamptz where org_id = ${orgId} and acked_at is null`,
    );
    await tx.execute(
      sql`update outbox_event set published_at = ${nowIso}::timestamptz where org_id = ${orgId} and published_at is null`,
    );
  });
}

/** The calendar only works out the nights ahead; those gone by were sold as the bookings say. */
async function nightsGoneBy({ db, orgId, nowIso }: Kit): Promise<void> {
  await asSystem(db, orgId, (tx) =>
    tx.execute(
      sql`update availability_day a set available = left_over.n, synced_available = left_over.n
          from (
            select d.room_type_id, d.date, greatest(0, rt.count_of_rooms - count(br.id))::int as n
            from availability_day d
              join room_type rt on rt.id = d.room_type_id
              left join booking_room br on br.room_type_id = d.room_type_id
                and br.checkin_date <= d.date and d.date < br.checkout_date
                and exists (select 1 from booking b where b.id = br.booking_id and b.status <> 'cancelled')
            where d.org_id = ${orgId} and d.date < ${nowIso.slice(0, 10)}::date
            group by d.room_type_id, d.date, rt.count_of_rooms) left_over
          where a.room_type_id = left_over.room_type_id and a.date = left_over.date`,
    ),
  );
}

/** A booking came in when its channel says so, and changed last with its last revision. */
async function bookedWhen({ db, orgId }: Kit): Promise<void> {
  await asSystem(db, orgId, (tx) =>
    tx.execute(
      sql`update booking b set updated_at = b.last_revision_inserted_at::timestamptz, created_at = (
            select min(r.inserted_at::timestamptz) from booking_revision r where r.booking_id = b.id)
          where b.org_id = ${orgId}`,
    ),
  );
}

async function createListing(
  tx: Tx,
  orgId: string,
  spec: ShowcaseProperty,
  today: LocalDate,
  userId: string,
  crypto: ReturnType<typeof createCrypto>,
  nowIso: string,
): Promise<Listing> {
  const repo = new DrizzlePropertyRepository(tx, orgId);
  const id = Id.next();
  // listings that share a scene start with a different picture of it
  const index = SHOWCASE_PROPERTIES.filter((p) => p.scene === spec.scene).indexOf(spec);
  await repo.insertProperty({
    id,
    orgId: orgId as Id,
    kind: spec.kind,
    title: spec.title,
    currency: "EUR",
    timezone: "Europe/Lisbon",
    state: "live",
    address: {
      street: spec.street,
      city: spec.city,
      postcode: spec.postcode,
      country: "PT",
    },
    settings: {
      content: {
        description: spec.description,
        photos: [0, 1, 2].map((v) => scenePhoto(spec.scene, (v + index) % 3)),
        amenities: spec.attributes.map((a) => a.replace(/_/g, " ")),
        email: "stay@casaatlantico.example",
        phone: "+351 210 000 000",
      },
      pricing: {
        markupBps: MARKUP_BPS,
        discounts: {
          weeklyBps: 1000,
          monthlyBps: 2000,
          earlyBirdBps: 0,
          earlyBirdDays: 90,
          lastMinuteBps: 0,
          lastMinuteDays: 3,
        },
      },
    },
  });
  await repo.insertPolicy({
    id: Id.next(),
    propertyId: id,
    title: "Standard",
    checkInTime: "15:00",
    checkOutTime: "11:00",
    cancellation: { type: "flexible", freeUntilDaysBefore: 5, lateFeePercent: 50 },
  });
  const roomTypes: Listing["roomTypes"] = [];
  const from = today.minusDays(150);
  for (const rt of spec.roomTypes) {
    const rtId = Id.next();
    const planId = Id.next();
    await repo.insertRoomType({
      id: rtId,
      propertyId: id,
      title: rt.title,
      countOfRooms: rt.count,
      occAdults: rt.adults,
      occChildren: rt.children,
      occInfants: 0,
      maxOccupancy: rt.adults + rt.children,
      defaultOccupancy: rt.adults,
      isSystemManaged: spec.kind === "single_unit",
    });
    const unitIds: string[] = [];
    for (let i = 0; i < rt.count; i++) {
      const unitId = Id.next();
      unitIds.push(unitId);
      await repo.insertUnit({
        id: unitId,
        propertyId: id,
        roomTypeId: rtId,
        name:
          spec.kind === "single_unit"
            ? spec.title
            : `${String((rt.adults > 2 ? 3 : 1) + Math.floor(i / 3))}0${String((i % 3) + 1)}`,
        isSystemManaged: spec.kind === "single_unit",
      });
    }
    await repo.insertRatePlan({
      id: planId,
      propertyId: id,
      roomTypeId: rtId,
      title: "Standard",
      currency: "EUR",
      parentRatePlanId: null,
    });
    const cells = [];
    for (let d = from; d.isBefore(today.plusDays(366)); d = d.plusDays(1))
      cells.push({
        ratePlanId: planId,
        date: d.toString(),
        values: {
          rate: nightPrice(spec, rt.priceFactor, d),
          minStay: spec.minStay,
          stopSell: false,
        },
      });
    await repo.seedRateCells(id, cells);
    await repo.seedAvailability(id, rtId, from.toString(), 516, rt.count);
    roomTypes.push({
      id: rtId,
      title: rt.title,
      count: rt.count,
      adults: rt.adults,
      ratePlanId: planId,
      unitIds,
      factor: rt.priceFactor,
    });
  }
  // the channels it sells on, connected and quiet
  for (const code of spec.channels.filter((c) => c !== "direct")) {
    const connectionId = Id.next();
    await tx.insert(schema.channelConnection).values({
      id: connectionId,
      orgId,
      propertyId: id,
      adapterCode: code,
      channexChannelId: `showcase-${code}-${spec.key}`,
      settings: code === "BookingCom" ? { hotel_id: "1000000" } : {},
      state: "active",
      isActive: true,
      // on the channels already: the calendar shows what guests pay there
      sentMarkupBps: MARKUP_BPS[channelKey(code) as OtaChannel] ?? 0,
      markupSentAt: nowIso,
      readiness: { ready: true, issues: [] },
      lastPushAt: nowIso,
    });
    await tx.insert(schema.channelMapping).values(
      roomTypes.map((r, i) => ({
        id: Id.next(),
        orgId,
        connectionId,
        ratePlanId: r.ratePlanId,
        otaRoomCode: `${code}-${spec.key}-${String(i + 1)}`,
        otaRateCode: "STD",
      })),
    );
  }
  if (spec.channels.includes("direct")) {
    await enableDirectChannel({ crypto }, tx, orgId, id, true);
    const engine = new DrizzleBookingEngineRepository(tx, orgId, crypto);
    await engine.saveSettings(id, {
      description: spec.description,
      attributes: spec.attributes,
      lat: spec.lat,
      lng: spec.lng,
      taxes: { ...SHOWCASE_TAXES },
      guarantee: { kind: "deposit_percent", percentBps: 3000 },
    });
    for (const [name, priceMinor, per] of [
      ["Airport transfer", 4500, "stay"],
      ["Breakfast basket", 1200, "person"],
      ["Travel cot", 1500, "stay"],
    ] as const)
      await engine.saveExtra({ propertyId: id, name, description: null, priceMinor, per } as never);
  }
  if (spec.guide !== "none") {
    const kinds = Object.keys(SHOWCASE_GUIDE) as GuideSectionKind[];
    const written = spec.guide === "full" ? kinds : kinds.slice(0, 4);
    await new DrizzleGuideRepository(tx, orgId).save(
      id,
      "en",
      {
        sections: written.map((kind): GuideSection => ({
          kind,
          heading: null,
          body: SHOWCASE_GUIDE[kind]!.body,
          fields: SHOWCASE_GUIDE[kind]!.fields ?? {},
        })),
        published: true,
      },
      userId,
    );
  }
  return { spec, id, roomTypes };
}

function makeBooking(
  l: Listing,
  rt: Listing["roomTypes"][number],
  arrival: LocalDate,
  departure: LocalDate,
  bookedOn: LocalDate,
  cancelled: boolean,
  g: { rand: () => number; pick: <T>(xs: readonly T[]) => T },
): MadeBooking {
  const total = l.spec.channels.reduce((n, c) => n + CHANNEL_WEIGHT[c]!, 0);
  let roll = g.rand() * total;
  let channel: string = l.spec.channels[0]!;
  for (const c of l.spec.channels) {
    roll -= CHANNEL_WEIGHT[c]!;
    if (roll <= 0) {
      channel = c;
      break;
    }
  }
  const nightly: Record<string, number> = {};
  for (let d = arrival; d.isBefore(departure); d = d.plusDays(1))
    nightly[d.toString()] = nightPrice(l.spec, rt.factor, d);
  const amount = Object.values(nightly).reduce((a, b) => a + b, 0);
  const id = Id.next();
  const guest = String(Math.floor(g.rand() * SHOWCASE_GUEST_COUNT));
  return {
    id,
    propertyId: l.id,
    roomTypeId: rt.id,
    arrival: arrival.toString(),
    departure: departure.toString(),
    bookedOn: bookedOn.toString(),
    cancelled,
    channel,
    channexBookingId: channel === "direct" ? `direct:${id}` : `showcase:${id}`,
    code: bookingReference(id),
    nightly,
    guest,
    adults: Math.max(1, Math.min(rt.adults, 1 + (Number(guest) % rt.adults))),
    commission: Math.round((amount * COMMISSION_BPS[channel]!) / 10_000),
  };
}

async function saveBooking(
  repo: DrizzleBookingRepository,
  l: Listing,
  b: MadeBooking,
  nowMs: number,
): Promise<void> {
  const rt = l.roomTypes.find((r) => r.id === b.roomTypeId)!;
  const g = showcaseGuest(Number(b.guest));
  // people book at any hour of the day, and nobody later today
  const at = (day: string): string => {
    const n = Number(b.guest);
    const time = Date.parse(`${day}T00:00:00.000Z`) + (480 + ((n * 97) % 840)) * 60_000;
    return new Date(time < nowMs ? time : nowMs - (4 + (n % 170)) * 60_000).toISOString();
  };
  const revision = (
    status: BookingRevisionPayload["status"],
    n: number,
    day: string,
  ): BookingRevisionPayload => ({
    revisionId: Id.next(),
    bookingId: b.channexBookingId,
    systemId: `${b.channexBookingId}:${String(n)}`,
    propertyId: l.id,
    status,
    arrivalDate: b.arrival,
    departureDate: b.departure,
    currency: "EUR",
    amount: Object.values(b.nightly).reduce((x, y) => x + y, 0),
    otaName: b.channel,
    otaReservationCode: b.code,
    insertedAt: at(day),
    rooms: [
      {
        roomTypeId: rt.id,
        ratePlanId: rt.ratePlanId,
        checkinDate: b.arrival,
        checkoutDate: b.departure,
        days: b.nightly,
        occupancy: { adults: b.adults, children: 0, infants: 0 },
        guests: [{ name: g.name, surname: g.surname }],
      },
    ],
    customer: {
      name: g.name,
      surname: g.surname,
      email: `${g.name}.${g.surname}@example.com`
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f\s]/g, ""),
      phone: `+351 910 000 ${String(100 + Number(b.guest))}`,
      country: g.country,
      language: g.language,
    },
    services: [],
    taxes: [],
    ...(b.commission > 0 ? { otaCommission: b.commission } : {}),
    ...(b.channel === "AirBNB" ? { paymentCollect: "ota" as const } : {}),
    raw: { source: "showcase" },
  });
  const created = revision("new", 1, b.bookedOn);
  const projection = projectRevision(created, b.id);
  await repo.applyRevision({
    revision: created,
    projection,
    diff: diffProjection(null, projection),
    events: [],
    now: created.insertedAt,
  });
  if (b.cancelled) {
    const cancelledOn = LocalDate.parse(b.bookedOn).plusDays(4).toString();
    const cancel = revision("cancelled", 2, cancelledOn);
    const next = projectRevision(cancel, b.id);
    await repo.applyRevision({
      revision: cancel,
      projection: next,
      diff: diffProjection(projection, next),
      events: [],
      now: cancel.insertedAt,
    });
  }
}

/** Rooms get their numbers the way a front desk would: first free unit, stay by stay. */
async function assignUnits(tx: Tx, roomTypeId: string, unitIds: string[]): Promise<void> {
  if (unitIds.length < 2) return;
  const rows = await rawRows<{ id: string; checkin: string; checkout: string }>(
    tx,
    sql`select br.id, br.checkin_date::text as checkin, br.checkout_date::text as checkout
        from booking_room br join booking b on b.id = br.booking_id
        where br.room_type_id = ${roomTypeId} and b.status <> 'cancelled' order by br.checkin_date, br.id`,
  );
  const freeFrom = new Map(unitIds.map((u) => [u, ""]));
  for (const r of rows) {
    const unit = unitIds.find((u) => freeFrom.get(u)! <= r.checkin);
    if (!unit) continue;
    freeFrom.set(unit, r.checkout);
    await tx.execute(sql`update booking_room set assigned_unit_id = ${unit} where id = ${r.id}`);
  }
}

async function seedOperations(
  db: Db,
  orgId: string,
  listings: Listing[],
  today: LocalDate,
  people: { owner: { id: string }; team: ShowcaseSeed["team"] },
  nowIso: string,
): Promise<void> {
  await asSystem(db, orgId, async (tx) => {
    const ops = new DrizzleOperationsRepository(tx, orgId);
    const crewId = Id.next();
    await ops.insertCrew({ id: crewId, name: "Lisbon crew", serviceArea: "Lisbon" });
    await ops.addCrewMember(crewId, people.team.dulce!.id);
    await ops.addCrewMember(crewId, people.team.nuno!.id);
    const checklistId = Id.next();
    await ops.insertChecklist({
      id: checklistId,
      name: "Standard changeover",
      taskType: "changeover",
      items: [
        { key: "linen", label: "Change the linen", requiresPhoto: false },
        { key: "bathroom", label: "Clean the bathroom", requiresPhoto: true },
        { key: "kitchen", label: "Clean the kitchen and empty the fridge", requiresPhoto: false },
        { key: "restock", label: "Restock coffee, soap and paper", requiresPhoto: false },
        { key: "check", label: "Test the lights, hot water and Wi-Fi", requiresPhoto: false },
      ],
    });
    for (const l of listings) {
      await ops.replan(l.id, today.minusDays(3).toString(), today.plusDays(120).toString(), {
        checkInTime: "15:00",
        checkOutTime: "11:00",
      });
      // the next days are staffed, further out is still to plan
      await tx.execute(
        sql`update turnover_task set assignee_id = ${l.spec.city === "Lisbon" ? people.team.dulce!.id : people.team.nuno!.id}, crew_id = ${crewId}, state = 'assigned', checklist_id = ${checklistId}
            where property_id = ${l.id} and date between ${today.toString()} and ${today.plusDays(2).toString()} and state = 'planned'`,
      );
      await tx.execute(
        sql`update turnover_task set state = 'inspected', done_at = ${nowIso}, inspected_at = ${nowIso} where property_id = ${l.id} and date < ${today.toString()} and state <> 'cancelled'`,
      );
      // stays behind us are checked out, the ones in progress checked in
      await tx.execute(
        sql`update booking set ops_state = 'checked_out' where property_id = ${l.id} and status <> 'cancelled' and departure_date <= ${today.toString()}`,
      );
      await tx.execute(
        sql`update booking set ops_state = 'checked_in' where property_id = ${l.id} and status <> 'cancelled' and arrival_date < ${today.toString()} and departure_date > ${today.toString()}`,
      );
    }
    const cascais = listings.find((l) => l.spec.key === "cascais")!;
    const alfama = listings.find((l) => l.spec.key === "alfama")!;
    await ops.insertIssue({
      id: Id.next(),
      propertyId: cascais.id,
      unitId: cascais.roomTypes[0]!.unitIds[0]!,
      reportedBy: people.team.nuno!.id,
      reportedVia: "cleaner",
      severity: "high",
      category: "pool",
      description: "The pool pump stops after an hour and the water is getting cloudy.",
    });
    await ops.insertIssue({
      id: Id.next(),
      propertyId: alfama.id,
      unitId: alfama.roomTypes[0]!.unitIds[0]!,
      reportedBy: people.team.dulce!.id,
      reportedVia: "cleaner",
      severity: "normal",
      category: "furniture",
      description: "One terrace chair is broken, the left back leg is loose.",
    });
  });
}

async function seedConversations(
  db: Db,
  orgId: string,
  crypto: ReturnType<typeof createCrypto>,
  listings: Listing[],
  made: MadeBooking[],
  today: LocalDate,
  nowMs: number,
  ownerId: string,
): Promise<void> {
  const t = today.toString();
  const live = made.filter((b) => !b.cancelled);
  const pools = {
    in_house: live.filter((b) => b.arrival < t && b.departure > t),
    arriving: live.filter(
      (b) => b.arrival >= t && b.arrival <= today.plusDays(2).toString() && b.bookedOn < t,
    ),
    upcoming: live.filter(
      (b) => b.arrival > today.plusDays(3).toString() && b.arrival < today.plusDays(60).toString(),
    ),
    departed: live.filter((b) => b.departure <= t && b.departure > today.minusDays(8).toString()),
  };
  const used = new Set<string>();
  await asSystem(db, orgId, async (tx) => {
    const repo = new DrizzleMessagingRepository(tx, orgId, crypto);
    for (const script of SHOWCASE_THREADS) {
      const b = pools[script.stay].find(
        (x) => !used.has(x.id) && !used.has(x.propertyId + script.stay),
      );
      const stay = b ?? pools[script.stay].find((x) => !used.has(x.id));
      if (!stay) continue;
      used.add(stay.id);
      used.add(stay.propertyId + script.stay);
      const [g] = await rawRows<{ guest_id: string | null }>(
        tx,
        sql`select guest_id from booking where id = ${stay.id}`,
      );
      const listing = listings.find((l) => l.id === stay.propertyId)!;
      const threadId = await repo.ensureThreadForBooking({
        bookingId: stay.id,
        propertyId: stay.propertyId,
        provider:
          stay.channel === "AirBNB"
            ? "airbnb"
            : stay.channel === "BookingCom"
              ? "booking_com"
              : stay.channel === "Expedia"
                ? "expedia"
                : "direct",
        arrivalDate: stay.arrival,
        departureDate: stay.departure,
        status: "new",
        timezone: "Europe/Lisbon",
        channexBookingId: stay.channexBookingId,
        guestId: g?.guest_id ?? null,
        createdAt: `${stay.bookedOn}T10:00:00.000Z`,
        updatedAt: `${stay.bookedOn}T10:00:00.000Z`,
        propertyTitle: listing.spec.title,
      });
      for (const m of script.messages) {
        const at = new Date(nowMs - m.minutesAgo * 60_000).toISOString();
        if (m.from === "guest") await repo.addInboundGuestMessage(threadId, m.text, at);
        else {
          const id = await repo.queueGuestMessage(threadId, {
            authorType: "staff",
            authorId: ownerId,
            body: m.text,
            sentAt: at,
          });
          await tx.execute(sql`update message set delivery_state = 'sent' where id = ${id}`);
          await tx.execute(sql`update message_thread set unread_count = 0 where id = ${threadId}`);
        }
      }
    }
  });
}

async function seedReviews(
  db: Db,
  orgId: string,
  crypto: ReturnType<typeof createCrypto>,
  made: MadeBooking[],
  today: LocalDate,
  nowMs: number,
  rand: () => number,
): Promise<void> {
  const past = made
    .filter((b) => !b.cancelled && b.channel !== "direct" && b.departure < today.toString())
    .sort((a, b) => (a.departure < b.departure ? 1 : -1));
  await asSystem(db, orgId, async (tx) => {
    const repo = new DrizzleMessagingRepository(tx, orgId, crypto);
    let i = 0;
    for (const b of past) {
      if (rand() > 0.55 || i >= 70) continue;
      const r = SHOWCASE_REVIEWS[i % SHOWCASE_REVIEWS.length]!;
      const at = new Date(
        Math.min(Date.parse(`${b.departure}T18:00:00Z`) + 2 * 86_400_000, nowMs - 3_600_000),
      ).toISOString();
      const g = showcaseGuest(Number(b.guest));
      await repo.upsertReview(
        b.propertyId,
        {
          id: `showcase-review-${b.id}`,
          bookingId: b.channexBookingId,
          rating: r.rating,
          text: r.text,
          ota: b.channel,
          insertedAt: at,
          guestName: `${g.name} ${g.surname}`,
          // the newest ones still wait for an answer
          ...(i > 4 ? { response: "Thank you for staying with us." } : {}),
        },
        new Date(nowMs).toISOString(),
      );
      i++;
    }
  });
}

async function seedOwners(
  db: Db,
  orgId: string,
  crypto: ReturnType<typeof createCrypto>,
  listings: Listing[],
  today: LocalDate,
  userId: string,
): Promise<void> {
  const byKey = (k: string) => listings.find((l) => l.spec.key === k)!;
  await asSystem(db, orgId, async (tx) => {
    const owners = new DrizzleOwnerRepository(tx, orgId, crypto);
    const people = [
      { name: "Família Moreira", email: "moreira@example.com", keys: ["alfama", "chiado"] },
      {
        name: "Helena Duarte",
        email: "helena@example.com",
        keys: ["lagos", "lagos_ground", "lagos_upper"],
      },
    ];
    const from = today.minusDays(200).toString().slice(0, 8) + "01";
    for (const p of people) {
      const { id } = await owners.createOwner({
        type: "individual",
        name: p.name,
        email: p.email,
        phone: null,
        address: { city: "Lisbon", country: "PT" },
        taxId: null,
        locale: "en",
        notes: null,
      });
      for (const key of p.keys)
        await owners.saveAgreement({
          ownerId: id,
          propertyId: byKey(key).id,
          unitIds: null,
          model: { kind: "commission_pct", rateBps: 2000 },
          commissionBasis: "net_of_ota_commission",
          deductibles: { maintenance: { kind: "at_cost" }, cleaning: { kind: "at_cost" } },
          cleaningFees: { kind: "kept" },
          ownerStays: { kind: "free" },
          ownerStayAllowanceNights: 21,
          payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
          vat: { onFee: false, rateBps: 0 },
          currency: "EUR",
          effectiveFrom: from,
          effectiveTo: null,
          createdBy: userId,
        });
    }
    const lastMonth = `${today.minusDays(today.day + 5).toString()}`;
    for (const [key, category, vendor, description, amountMinor] of [
      ["alfama", "maintenance", "Canalizações Silva", "Repair of the kitchen tap", 8500],
      ["lagos", "maintenance", "Piscinas do Sul", "Pool service, monthly", 22000],
    ] as const) {
      const id = await owners.createExpense({
        propertyId: byKey(key).id,
        unitId: null,
        date: lastMonth,
        category,
        vendor,
        description,
        amountMinor,
        currency: "EUR",
        rebillable: true,
        rebillReason: null,
        submittedBy: userId,
        maintenanceIssueId: null,
      });
      await owners.approveExpense(id, userId, false);
    }
  });
}

/** What was on the books on each of the last weeks: pace and pickup need the past, which cannot be rebuilt later. */
async function seedSnapshots(
  db: Db,
  orgId: string,
  listings: Listing[],
  made: MadeBooking[],
  today: LocalDate,
): Promise<void> {
  await asSystem(db, orgId, async (tx) => {
    for (const l of listings) {
      const rooms = l.roomTypes.reduce((n, r) => n + r.count, 0);
      const mine = made.filter((b) => b.propertyId === l.id && !b.cancelled);
      for (const back of [56, 42, 28, 14, 7, 1]) {
        const day = today.minusDays(back);
        const sold = new Map<string, { n: number; minor: number }>();
        for (const b of mine) {
          if (b.bookedOn > day.toString()) continue;
          for (const [date, minor] of Object.entries(b.nightly)) {
            const s = sold.get(date) ?? { n: 0, minor: 0 };
            sold.set(date, { n: s.n + 1, minor: s.minor + minor });
          }
        }
        const rows = Array.from({ length: 150 }, (_, i) => {
          const stay = day.plusDays(i).toString();
          const s = sold.get(stay) ?? { n: 0, minor: 0 };
          return {
            orgId,
            propertyId: l.id,
            stayDate: stay,
            snapshotDate: day.toString(),
            roomsAvailable: rooms,
            roomsSold: Math.min(rooms, s.n),
            roomRevenueMinor: s.minor,
            currency: "EUR",
          };
        });
        await tx.insert(schema.otbSnapshot).values(rows).onConflictDoNothing();
      }
    }
  });
}
