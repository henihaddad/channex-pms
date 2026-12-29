import { checkSellable, Id, type Id as IdT, type LocalDate } from "@pms/core";
import {
  DrizzleAriStore,
  DrizzleIdentityRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  type Tx,
} from "@pms/db";
import type { FakeProvider } from "@pms/connectivity";
import { bookStaffStay, type StaffStay } from "@pms/jobs";
import { identity } from "../auth-flows";
import type { WebContainer } from "../container";
import { seedAutomatic } from "./automatic";
import { ASKING, DIRECT } from "./data";
import { seedLog } from "./log";
import { seedOversights } from "./prices";
import { asHost, loadPlaces } from "./seed";
import type { PlacedProperty } from "./stays";
import { STAFF } from "./team";
import { seedDay } from "./today";

/** What every login of the sample opens with. */
export const PASSWORD = "correct horse battery staple";

/** So many days on from the first that suits them, guests take the next free ones. */
const LOOKS_DAYS = 60;
/** What Airbnb leaves the host of the nights, in per mille. */
const AIRBNB_LEAVES = 845;

/**
 * The last step: a few guests who booked with the host themselves, two on Airbnb who wait for a yes,
 * the day as far as it is, the automatic messages of the last month, and a login for everybody on
 * the team and for an owner, or the page a link opens.
 */
export async function seedLatest(
  c: WebContainer,
  tx: Tx,
  input: { orgId: string; userId: string; fake: FakeProvider },
): Promise<{
  direct: number;
  asking: number;
  logins: Array<{ name: string; email: string }>;
  links: Array<{ name: string; page: string }>;
}> {
  const { orgId, userId, fake } = input;
  const places = await loadPlaces(tx, orgId);
  const today = c.clock.today("Europe/Lisbon");

  let direct = 0;
  for (const d of DIRECT) {
    const p = places.find((x) => x.key === d.listing);
    const found = p && (await firstFree(tx, orgId, p, d, today));
    if (!found) continue;
    const [name, surname] = d.guest;
    const booked = await bookStaffStay(c, tx, orgId, {
      ...found.stay,
      guest: { name, surname },
      email: `${name}.${surname}@example.com`.toLowerCase(),
      language: d.language,
      payment: d.paid ? "card" : "later",
      allowBroken: false,
      askGuest: !d.paid,
      confirm: false,
      source: d.source,
      createdBy: userId,
    });
    if (booked.ok) direct += 1;
  }
  const asking = await seedAsking(c, tx, orgId, { places, today, fake });

  await asHost(tx, userId);
  const nowMs = c.clock.now().epochMilliseconds;
  await seedDay(tx, places, { orgId, userId, today, nowMs });
  await seedAutomatic(c, tx, { orgId, today, nowMs });
  await seedOversights(tx, places, { orgId, userId, today, nowMs });
  const logins = await seedLogins(tx, c, orgId, userId);
  await seedLog(c, tx, { orgId, userId, today, nowMs });
  return { direct, asking, logins, links: await linksOf(tx, orgId) };
}

/** The first nights that are free, for so many people, in the first room type of a place. */
async function firstFree(
  tx: Tx,
  orgId: string,
  p: PlacedProperty,
  want: { from: number; nights: number; adults: number },
  today: LocalDate,
): Promise<{ stay: StaffStay; nightsMinor: number } | null> {
  const [room] = p.roomTypes;
  if (!room) return null;
  const day = (i: number) => today.plusDays(want.from + i).toString();
  const span = [day(0), day(LOOKS_DAYS + want.nights)] as const;
  const cells = await new DrizzlePropertyRepository(tx, orgId).rateCells(room.planId, ...span);
  const left = await new DrizzleAriStore(tx).roomsLeft(p.id, ...span);
  const availability = new Map(
    left.flatMap((n) => (n.roomTypeId === room.id ? [[n.date, n.available] as const] : [])),
  );
  for (let i = 0; i < LOOKS_DAYS; i++) {
    const dates = { arrivalDate: day(i), departureDate: day(i + want.nights) };
    const { ok, totalMinor } = checkSellable({ ...dates, rateCells: cells, availability });
    if (!ok) continue;
    const party = { adults: want.adults, children: 0, pets: 0 };
    return {
      stay: {
        ...{ propertyId: p.id, roomTypeId: room.id, ratePlanId: room.planId, ...dates },
        ...{ ...party, waived: [], totalMinor: null },
      },
      nightsMinor: totalMinor,
    };
  }
  return null;
}

/**
 * Two guests of Airbnb who ask first and wait for a yes: through the pretend channel, or in the
 * words of its feed where no channel knows the places.
 */
async function seedAsking(
  c: WebContainer,
  tx: Tx,
  orgId: string,
  { places, today, fake }: { places: PlacedProperty[]; today: LocalDate; fake: FakeProvider },
): Promise<number> {
  let asking = 0;
  for (const a of ASKING) {
    const p = places.find((x) => x.key === a.listing);
    const found = p && (await firstFree(tx, orgId, p, { ...a, adults: a.guests }, today));
    if (!found) continue;
    const payout = Math.round((found.nightsMinor * AIRBNB_LEAVES) / 1000);
    const at = new Date(c.clock.now().epochMilliseconds - a.minutesAgo * 60_000).toISOString();
    const guest = { propertyId: p.remote!, guestName: a.guest };
    fake.nowSource = () => at;
    const { threadId } = fake.emitBookingRequest({
      ...{ ...guest, kind: a.kind, guests: a.guests },
      ...{ checkIn: found.stay.arrivalDate, checkOut: found.stay.departureDate },
      payoutText: `€${String(Math.trunc(payout / 100))}.${String(payout % 100).padStart(2, "0")}`,
    });
    if (a.says && threadId) fake.emitGuestMessage({ ...guest, threadId, body: a.says });
    asking += 1;
  }
  fake.nowSource = () => new Date().toISOString();
  return asking;
}

/** Where the links of those without an account lead. */
async function linksOf(tx: Tx, orgId: string): Promise<Array<{ name: string; page: string }>> {
  const links = await rawRows<{ name: string; tokenSealed: string }>(
    tx,
    sql`select u.name, l.token_enc as "tokenSealed" from personal_link l join "user" u on u.id = l.user_id
        where l.org_id = ${orgId} order by u.name`,
  );
  const service = await identity(tx);
  const pages: Array<{ name: string; page: string }> = [];
  for (const l of links) pages.push({ name: l.name, page: `/cleaner/${await service.keyOf(l)}` });
  return pages;
}

/** Everybody on the team gets a password; the owner of the garden house gets into the portal. */
async function seedLogins(
  tx: Tx,
  c: WebContainer,
  orgId: string,
  userId: string,
): Promise<Array<{ name: string; email: string }>> {
  const passwordHash = await c.hasher.hash(PASSWORD);
  const logins = await rawRows<{ name: string; email: string }>(
    tx,
    sql`update "user" u set password_hash = ${passwordHash} from "grant" g
        where g.org_id = ${orgId} and g.subject_id = u.id and g.role_key in ${STAFF} and u.email is not null and u.password_hash is null returning u.name, u.email`,
  );
  const owners = new DrizzleOwnerRepository(tx, orgId, c.crypto);
  const [teresa] = await rawRows<{ id: string; name: string; groupId: string }>(
    tx,
    sql`select id, name, group_id as "groupId" from owner where org_id = ${orgId} and user_id is null order by created_at, id limit 1`,
  );
  if (!teresa) return logins;
  const id = Id.next();
  const email = `${teresa.name.split(" ")[0]!.toLowerCase()}+${orgId.slice(-6)}@example.com`;
  await tx.insert(schema.user).values({ id, name: teresa.name, email, passwordHash });
  await new DrizzleIdentityRepository(tx).createGrant({
    id: Id.next(),
    orgId: orgId as IdT,
    subjectType: "user",
    subjectId: id,
    roleKey: "owner",
    customRoleId: null,
    scopeType: "group",
    scopeId: teresa.groupId as IdT,
    overrides: null,
    expiresAt: null,
    createdBy: userId as IdT,
  });
  await owners.linkPortalUser(teresa.id, id);
  return [...logins, { name: teresa.name, email }];
}
