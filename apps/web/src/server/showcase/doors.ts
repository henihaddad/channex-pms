import { credentialWindow, guestCode, localToInstant, type LocalDate } from "@pms/core";
import { mulberry32 } from "@pms/connectivity";
import { DrizzleAccessRepository, sql, type NewCode, type Tx } from "@pms/db";
import { planAccess } from "@pms/jobs";
import type { WebContainer } from "../container";
import { DOORS, type ShowcaseDoor } from "./data";
import type { SeededStay } from "./history";
import type { PlacedProperty } from "./stays";

const ZONE = "Europe/Lisbon";
/** So many guests of the next days whose code nobody has put into the lock's app yet. */
const LEFT_TO_DO = 2;
/** So many days back every guest still has the code that was made for them. */
const CODES_KEPT_DAYS = 14;

/** A door of a place: the one everybody passes, or that of one room. */
interface Door {
  unitId: string | null;
  opens: "door" | "key_box";
  code: string | null;
  digits: number;
}

/**
 * Where each door is said, and who has been told: guests who are there know their code. The lock's
 * app has those of the coming days but for the last ones; a door that knows one code at a time has
 * that of whoever is there, until the clean before the next guest.
 */
export async function seedDoors(
  tx: Tx,
  c: WebContainer,
  orgId: string,
  places: PlacedProperty[],
  stays: readonly SeededStay[],
  today: LocalDate,
): Promise<void> {
  const repo = new DrizzleAccessRepository(tx, orgId, c.crypto);
  const nowIso = c.clock.now().toString();
  const evening = (day: number) =>
    new Date(localToInstant(today.plusDays(day).toString(), "18:10", ZONE)).toISOString();
  const past: NewCode[] = [];
  for (const p of places) {
    const door = DOORS[p.key];
    if (!door) continue;
    const { said, doors } = await sayDoor(repo, p, door, today);
    if (door.way !== "met")
      past.push(...codesOfPastGuests(p, stays, { door, said, doors, today, nowIso, evening }));
  }
  await repo.issue(past, nowIso);
  await tx.execute(
    sql`update access_credential set delivery_state = 'delivered' where org_id = ${orgId}`,
  );
  for (const p of places)
    if (DOORS[p.key])
      await planAccess({ clock: c.clock, crypto: c.crypto }, tx, orgId, { propertyId: p.id });
  await tellTheDoors(tx, repo, orgId, { stays, today, nowIso, evening });
}

async function sayDoor(
  repo: DrizzleAccessRepository,
  p: PlacedProperty,
  door: ShowcaseDoor,
  today: LocalDate,
): Promise<{ said: string; doors: Door[] }> {
  const { way, opens = "door", code = null, digits = 6, setter = "office", roomDigits } = door;
  const day = today.minusDays(door.saidDaysAgo).toString();
  const said = new Date(localToInstant(day, "10:30", ZONE)).toISOString();
  const rooms: Door[] = roomDigits
    ? p.roomTypes
        .flatMap((rt) => rt.units)
        .map((unitId) => ({ unitId, opens: "door", code: null, digits: roomDigits }))
    : [];
  const common = { mainLocale: "en", notes: {}, staffNote: null };
  await repo.saveWays(
    p.id,
    [
      {
        ...{ ...common, unitId: null, way, opens, code, digits, setter, notes: door.notes },
        staffNote: door.staffNote ?? null,
      },
      ...rooms.map((room) => ({
        ...{ ...common, ...room, way: "per_guest" as const, setter: "office" as const },
      })),
    ],
    said,
  );
  return { said, doors: [{ unitId: null, opens, code, digits }, ...rooms] };
}

/** Whoever has left already was told a code too: everybody's, or the one made for them. */
function codesOfPastGuests(
  p: PlacedProperty,
  stays: readonly SeededStay[],
  at: {
    door: ShowcaseDoor;
    said: string;
    doors: readonly Door[];
    today: LocalDate;
    nowIso: string;
    evening: (day: number) => string;
  },
): NewCode[] {
  const were = stays
    .filter((s) => s.place === p && s.from + s.nights <= 0 && s.from > -at.door.saidDaysAgo)
    .sort((a, b) => a.from + a.nights - (b.from + b.nights));
  const r = mulberry32(were.length);
  const codes: NewCode[] = [];
  for (const s of were) {
    const [first, last] = [at.today.plusDays(s.from), at.today.plusDays(s.from + s.nights)];
    const dates = { arrivalDate: first.toString(), departureDate: last.toString() };
    const window = credentialWindow({ ...dates, timezone: ZONE });
    if (Date.parse(window.validTo) > Date.parse(at.nowIso)) continue;
    for (const { unitId, opens, code, digits } of at.doors) {
      if (unitId !== null && unitId !== s.unitId) continue;
      if (code === null && s.from + s.nights < -CODES_KEPT_DAYS) continue;
      codes.push({
        ...{ propertyId: p.id, bookingId: s.bookingId, unitId, opens, window },
        ...{ madeBy: code === null ? "guest" : "fixed", set: true, hours: false },
        ...{ code: code ?? guestCode(digits, (below) => Math.floor(r() * below)) },
        ...{ issuedBy: "sample", at: code === null ? at.evening(s.from - 1) : at.said },
      });
    }
  }
  return codes;
}

/** What somebody has typed into the doors by now, and the guests who know their code. */
async function tellTheDoors(
  tx: Tx,
  repo: DrizzleAccessRepository,
  orgId: string,
  at: {
    stays: readonly SeededStay[];
    today: LocalDate;
    nowIso: string;
    evening: (day: number) => string;
  },
): Promise<void> {
  const { today } = at;
  const due = await repo.toSet({
    nowIso: at.nowIso,
    untilIso: `${today.plusDays(7).toString()}T00:00:00Z`,
  });
  const soon = due.filter((d) => !d.alone && d.arrivalDate <= today.plusDays(2).toString());
  const waiting = new Set(
    soon
      .filter((d) => d.arrivalDate > today.toString())
      .slice(-LEFT_TO_DO)
      .map((d) => d.id),
  );
  const there = at.stays.filter((s) => s.from < 0 && s.from + s.nights >= 0);
  const lived = new Set(there.map((s) => s.place.id));
  const known = new Set<string>();
  for (const d of due) {
    const door = `${d.propertyId}:${d.unitId ?? ""}`;
    const comes = d.arrivalDate >= today.toString();
    if (d.alone ? known.has(door) || (comes && lived.has(d.propertyId)) : waiting.has(d.id))
      continue;
    known.add(door);
    // typed in the evening before, or yesterday evening for whoever is still to come
    const arrived = at.stays.find((s) => s.bookingId === d.bookingId)?.from ?? 0;
    await repo.markSet(d.id, at.evening(Math.min(arrived, 0) - 1));
  }
  // a code is as old as its booking, and on the door a while later
  await tx.execute(sql`
    update access_credential c set issued_at = least(c.issued_at, b.created_at + interval '1 minute'),
      set_at = case when c.set_at is null then null else least(now(), greatest(c.set_at, b.created_at + interval '20 minutes')) end
    from booking b where b.id = c.booking_id and c.org_id = ${orgId} and c.made_by <> 'fixed'`);
  await repo.markTold(...there.map((s) => s.bookingId));
}
