import { Id, localToInstant, type LocalDate } from "@pms/core";
import {
  chunks,
  DrizzleBookingRepository,
  DrizzleOperationsRepository,
  lockPlaces,
  schema,
  sql,
  type TakenIn,
  type Tx,
} from "@pms/db";
import { recountAhead } from "@pms/jobs";
import type { WebContainer } from "../container";
import { KEPT } from "./data";
import { drawStays, wordsOf, type PlacedProperty, type ShowcaseStay } from "./stays";

/** A stay of the sample and where it is kept. */
export interface SeededStay extends ShowcaseStay, Omit<TakenIn, "roomIds"> {
  roomId: string;
  /** What the channel, or the desk, calls the booking. */
  remoteId: string;
  otaName: string;
  nightsMinor: number;
  /** They were to come yesterday, nobody has seen them, and nobody has said so yet. */
  absent: boolean;
}

interface History {
  orgId: string;
  userId: string;
  today: LocalDate;
  nowMs: number;
  pastDays: number;
  futureDays: number;
  syncedAt: string;
}

const ZONE = "Europe/Lisbon";
/** Nobody books longer ahead than this: the very first guest booked after the place was connected. */
const CONNECTED_BEFORE = 260;

/**
 * Every stay there was and is to be, in a few statements: the bookings with all that was said of
 * them, their rooms, who is there and who has left, the nights that are left to sell and the
 * check-in forms.
 */
export async function seedStays(
  c: WebContainer,
  tx: Tx,
  places: PlacedProperty[],
  h: History,
): Promise<SeededStay[]> {
  const { orgId, today, nowMs } = h;
  await seedConnections(tx, places, h);
  const told = wordsOf(drawStays(places, { seed: 20261227, ...h }), { seed: 20261228, ...h });
  const kept = await new DrizzleBookingRepository(tx, orgId, c.crypto).takeInNew(
    told.map(({ words }) => words),
  );
  const stays = told.map(({ stay, words }) => {
    const [{ revision }] = words;
    const { roomIds, ...where } = kept.get(revision.bookingId)!;
    return {
      ...{ ...stay, ...where, roomId: roomIds[0]!, remoteId: revision.bookingId },
      ...{ otaName: revision.otaName, nightsMinor: revision.amount, absent: false },
    };
  });
  const live = stays.filter((s) => s.cancelled === null);
  const nobody = live.find(neverCame);
  if (nobody) nobody.absent = true;
  await giveRooms(tx, live);
  await seedStayStates(
    tx,
    live.filter((s) => !s.absent),
    h,
  );
  await keepNights(tx, places, h);
  await lockPlaces(
    tx,
    places.map((p) => p.id),
  );
  for (const { id } of places.flatMap((p) => p.roomTypes))
    await recountAhead(tx, orgId, id, today.toString(), nowMs, "sample");
  await seedForms(tx, c, live, h);
  return stays;
}

async function seedConnections(tx: Tx, places: PlacedProperty[], h: History): Promise<void> {
  const { orgId } = h;
  const since = `${h.today.minusDays(h.pastDays + CONNECTED_BEFORE).toString()}T09:00:00Z`;
  await tx.execute(
    sql`update property set created_at = ${since}::timestamptz where org_id = ${orgId} and created_at > ${since}::timestamptz`,
  );
  const accounts = new Map(
    (
      [
        ["AirBNB", "Airbnb"],
        ["BookingCom", "Booking.com"],
        ["VRBO", "Vrbo"],
      ] as const
    ).map(([adapterCode, label]) => [adapterCode, { id: Id.next(), orgId, adapterCode, label }]),
  );
  await tx.insert(schema.channelAccount).values([...accounts.values()]);
  const connections = places.flatMap((p) =>
    p.listing.channels.map((code) => ({ id: Id.next(), code, place: p })),
  );
  const number = (i: number) => 4_338 + i * 317;
  // an account on Airbnb is one channel that every listing is tied to (spec 07 CH-5)
  const onAirbnb = Id.next();
  await tx.insert(schema.channelConnection).values(
    connections.map(({ id, code, place }, i) => {
      const airbnb = code === "AirBNB";
      return {
        ...{ id, orgId, propertyId: place.id, adapterCode: code, state: "active", isActive: true },
        channelAccountId: accounts.get(code)!.id,
        settings: airbnb ? { managedIn: "channex" } : { hotel_id: String(1_000_000 + number(i)) },
        // a customer's sample is on no channel, and nothing in it says it is
        channexChannelId: place.remote === null ? null : airbnb ? onAirbnb : Id.next(),
        readiness: { ready: true, issues: [] },
        ...{ lastPushAt: h.syncedAt, createdAt: since },
      };
    }),
  );
  await tx.insert(schema.channelMapping).values(
    connections.flatMap(({ id, place }, i) =>
      place.roomTypes.map((room) => ({
        ...{ id: Id.next(), orgId, connectionId: id, ratePlanId: room.planId },
        ...{ otaRoomCode: String(number(i) * 100 + 1), otaRateCode: "standard" },
      })),
    ),
  );
  await comparedLastNight(tx, places, h);
}

/** Every night each place is compared with its channels (spec 05 §5.4.6): nothing differed this time. */
async function comparedLastNight(
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, today, nowMs }: History,
): Promise<void> {
  const tonight = localToInstant(today.toString(), "03:12", ZONE);
  const from = tonight < nowMs ? tonight : tonight - 24 * 3_600_000;
  const last = places.map((p, i) => ({
    id: p.id,
    at: new Date(from + i * 14_000).toISOString(),
  }));
  await tx.execute(
    sql`update property p set settings = p.settings || jsonb_build_object('lastVerifiedAt', x.at, 'lastDrift', 0)
        from jsonb_to_recordset(${JSON.stringify(last)}::jsonb) as x(id uuid, at text) where p.id = x.id and p.org_id = ${orgId}`,
  );
}

/** Every stay in its room, so the calendar has no loose bookings. */
async function giveRooms(tx: Tx, stays: readonly SeededStay[]): Promise<void> {
  const rooms = stays.map((s) => ({ room: s.roomId, unit: s.unitId }));
  await tx.execute(
    sql`update booking_room br set assigned_unit_id = x.unit from jsonb_to_recordset(${JSON.stringify(rooms)}::jsonb) as x(room uuid, unit uuid) where br.id = x.room`,
  );
}

/** Nights that nobody can book: an owner's own week, and one for the workmen. */
async function keepNights(
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, today }: History,
): Promise<void> {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  for (const { listing, from, nights, reason, note } of KEPT) {
    const place = places.find((p) => p.key === listing);
    const [room] = place?.roomTypes ?? [];
    if (!place || !room) continue;
    await ops.insertBlock({
      ...{ id: Id.next(), propertyId: place.id, roomTypeId: room.id, unitId: room.units[0]! },
      ...{ dateFrom: today.plusDays(from).toString() },
      ...{ dateTo: today.plusDays(from + nights).toString() },
      ...{ reason, reducesAvailability: true, note },
    });
  }
}

/** Whoever was to come yesterday, has a room in the guest house and has not been seen. */
const neverCame = (s: SeededStay): boolean =>
  s.from === -1 && s.nights > 1 && s.soldBy === "BookingCom" && s.place.key === "largo";

async function seedStayStates(
  tx: Tx,
  stays: readonly SeededStay[],
  { orgId, userId, today }: History,
): Promise<void> {
  const at = (day: number, time: string) =>
    new Date(localToInstant(today.plusDays(day).toString(), time, ZONE)).toISOString();
  const states = stays
    .filter((s) => s.from < 0)
    .map((s) => {
      const left = s.from + s.nights < 0;
      return {
        ...{ orgId, bookingRoomId: s.roomId, bookingId: s.bookingId, updatedBy: userId },
        ...{ state: left ? "checked_out" : "checked_in", checkedInAt: at(s.from, "17:10") },
        checkedOutAt: left ? at(s.from + s.nights, "10:40") : null,
      };
    });
  for (const some of chunks(states)) await tx.insert(schema.stayState).values(some);
}

/** Those who travel with the guests of the check-in forms. */
const WITH_THEM = ["Alex", "Sam", "Robin", "Mika", "Noa", "Kim", "Toni"];
const HOURS = ["16:30", "18:00", "19:30", "21:00"];
/** What some write on the form, days after they booked. */
const ON_THE_FORM = [
  "Two single beds, please, if that is possible.",
  "Is there a supermarket that is open on Sunday?",
  "One of us does not eat gluten.",
];

/** Most guests of these days have filled in their check-in form; the later they come, the fewer. */
async function seedForms(
  tx: Tx,
  c: WebContainer,
  stays: readonly SeededStay[],
  { orgId, today }: History,
): Promise<void> {
  const near = stays
    .filter((s) => s.from + s.nights > 0 && s.from <= 5)
    .sort((a, b) => a.from - b.from);
  const written = await Promise.all(ON_THE_FORM.map((text) => c.crypto.seal(text)));
  // who is there has filled it in but for one, who comes this week every other
  const filled = near
    .map((s, i) => ({ s, i }))
    .filter(({ s, i }) => (s.from < 0 ? i !== 3 : i % (s.from < 2 ? 3 : 2) !== 0));
  if (filled.length === 0) return;
  await tx.insert(schema.preCheckin).values(
    filled.map(({ s, i }) => {
      const day = today.plusDays(Math.min(s.from, 0) - 1 - (i % 2)).toString();
      const done = localToInstant(day, `${String(10 + (i % 10))}:24`, ZONE);
      return {
        ...{ bookingId: s.bookingId, orgId, completedAt: new Date(done).toISOString() },
        preferencesEnc: i % 5 === 0 ? written[(i / 5) % written.length]! : null,
        guests: Array.from({ length: s.adults }, (_, k) => ({
          name: k === 0 ? s.guest.name : WITH_THEM[(i + k) % WITH_THEM.length]!,
          surname: s.guest.surname,
        })),
      };
    }),
  );
  const hours = filled.map(({ s, i }) => ({ id: s.bookingId, hour: HOURS[i % HOURS.length]! }));
  await tx.execute(
    sql`update booking b set arrival_hour = x.hour from jsonb_to_recordset(${JSON.stringify(hours)}::jsonb) as x(id uuid, hour text) where b.id = x.id`,
  );
}
