import { DEFAULT_PRICING, Id, type Id as IdT, type StayFee } from "@pms/core";
import {
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleIdentityRepository,
  DrizzleJourneyRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePricingDefaultsRepository,
  rawRows,
  schema,
  sql,
  type Tx,
} from "@pms/db";
import type { FakeProvider } from "@pms/connectivity";
import { bookStaffStay, priceStaffStay, type StaffStay } from "@pms/jobs";
import { identity } from "../auth-flows";
import type { WebContainer } from "../container";
import { ASKING, CHARGES, CLEANS, DIRECT } from "./data";
import { asHost, loadPlaces, type PlacedProperty } from "./seed";

/** What every login of the sample opens with. */
export const PASSWORD = "correct horse battery staple";

/**
 * The last step: what a stay costs beyond its nights, a few guests who booked with the host
 * themselves, two on Airbnb who wait for a yes, the cleans of today given out, the automatic
 * messages switched on, and a login for those who clean and for an owner, or the page a link opens.
 * It asks which nights are free, so the bookings of the step before must have reached the calendar
 * (the drain hook).
 */
export async function seedLatest(
  c: WebContainer,
  fake: FakeProvider,
  input: { orgId: string; userId: string },
): Promise<{
  direct: number;
  asking: number;
  logins: Array<{ name: string; email: string }>;
  links: Array<{ name: string; page: string }>;
}> {
  const { orgId, userId } = input;
  const places = await loadPlaces(c, orgId);
  const today = c.clock.today("Europe/Lisbon");
  const within = <T>(run: (tx: Tx) => Promise<T>) => asSystem(c.db.db, orgId, run);
  await within((tx) => seedCharges(tx, c, orgId, places));

  /** The first nights that are free, for so many people, in the first room type of a place. */
  const free = async (
    tx: Tx,
    p: PlacedProperty,
    want: { from: number; nights: number; adults: number },
  ): Promise<{ stay: StaffStay; nightsMinor: number } | null> => {
    const [room] = p.roomTypes;
    const plan = p.idMap.ratePlans.find((x) => x.remote === room?.planRemote)?.local;
    if (!room || !plan) return null;
    for (let i = want.from; i < want.from + 60; i++) {
      const stay: StaffStay = {
        propertyId: p.id,
        roomTypeId: room.id,
        ratePlanId: plan,
        arrivalDate: today.plusDays(i).toString(),
        departureDate: today.plusDays(i + want.nights).toString(),
        adults: want.adults,
        children: 0,
        pets: 0,
        waived: [],
        totalMinor: null,
      };
      const { priced, broken, nightly } = await priceStaffStay(c, tx, orgId, stay);
      if (priced && broken.length === 0)
        return { stay, nightsMinor: Object.values(nightly).reduce((a, b) => a + b, 0) };
    }
    return null;
  };

  let direct = 0;
  for (const d of DIRECT) {
    const p = places.find((x) => x.key === d.listing);
    if (!p) continue;
    await within(async (tx) => {
      const found = await free(tx, p, d);
      if (!found) return;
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
    });
  }

  let asking = 0;
  for (const a of ASKING) {
    const p = places.find((x) => x.key === a.listing);
    if (!p) continue;
    const found = await within((tx) => free(tx, p, { ...a, adults: a.guests }));
    if (!found) continue;
    // what Airbnb would leave the host of the nights
    const payout = Math.round((found.nightsMinor * 845) / 1000);
    const at = new Date(c.clock.now().epochMilliseconds - a.minutesAgo * 60_000).toISOString();
    fake.nowSource = () => at;
    const { threadId } = fake.emitBookingRequest({
      propertyId: p.remote,
      kind: a.kind,
      checkIn: found.stay.arrivalDate,
      checkOut: found.stay.departureDate,
      guests: a.guests,
      guestName: a.guest,
      payoutText: `€${String(Math.trunc(payout / 100))}.${String(payout % 100).padStart(2, "0")}`,
    });
    if (a.says && threadId)
      fake.emitGuestMessage({ propertyId: p.remote, threadId, body: a.says, guestName: a.guest });
    asking += 1;
  }
  fake.nowSource = () => new Date().toISOString();

  await asHost(c, orgId, userId, (tx) =>
    seedCleans(tx, orgId, places, today.toString(), today.plusDays(1).toString()),
  );

  const logins = await within(async (tx) => {
    const journey = new DrizzleJourneyRepository(tx, orgId, c.crypto);
    for (const m of await journey.messages())
      await journey.setEnabled(m.id, true, c.clock.now().toString());
    return seedLogins(tx, c, orgId, userId);
  });
  return { direct, asking, logins, links: await within((tx) => linksOf(tx, orgId)) };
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

async function seedCharges(tx: Tx, c: WebContainer, orgId: string, places: PlacedProperty[]) {
  const pricing = new DrizzlePricingDefaultsRepository(tx);
  const engine = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
  for (const p of places) {
    const charge = CHARGES[p.key];
    if (!charge) continue;
    const cleaning: StayFee = {
      id: "cleaning",
      kind: "cleaning",
      name: null,
      amountMinor: charge.cleaningMinor,
      per: "stay",
      includedGuests: null,
      minNights: null,
      maxNights: null,
    };
    await pricing.save(p.id, {
      ...DEFAULT_PRICING,
      discounts: { ...DEFAULT_PRICING.discounts, weeklyBps: 800, monthlyBps: 2000 },
      fees: charge.cleaningMinor > 0 ? [cleaning] : [],
    });
    await engine.saveSettings(p.id, {
      taxes: { vatBps: 0, cityTaxPerPersonNightMinor: charge.cityTaxMinor, cityTaxMaxNights: 7 },
    });
  }
}

/**
 * Yesterday's cleans are done, today's have their people, and Ana has said yes to hers. Those of
 * the guest house tomorrow wait for somebody, as on most days.
 */
async function seedCleans(
  tx: Tx,
  orgId: string,
  places: PlacedProperty[],
  today: string,
  tomorrow: string,
) {
  const ops = new DrizzleOperationsRepository(tx, orgId);
  const team = await rawRows<{ id: string; name: string; crewId: string | null }>(
    tx,
    sql`select u.id, u.name, (select m.crew_id from crew_member m join crew c on c.id = m.crew_id where m.user_id = u.id and c.org_id = ${orgId} limit 1) as "crewId"
        from "user" u join "grant" g on g.subject_id = u.id where g.org_id = ${orgId} and g.role_key = 'cleaner'`,
  );
  const since = await rawRows<{ from: string }>(
    tx,
    sql`select coalesce(min(date), ${today}::date)::text as "from" from turnover_task where org_id = ${orgId}`,
  );
  for (const t of await ops.tasksBetween(since[0]!.from, tomorrow)) {
    const key = places.find((p) => p.id === t.propertyId)?.key ?? "";
    const who = team.find((u) => u.name === CLEANS[key]);
    if (!who || (t.date === tomorrow && key === "largo")) continue;
    // where somebody cleans regularly it is theirs already
    if (t.assigneeId !== who.id) await ops.reassign(t.id, who.id, who.crewId);
    if (t.date < today)
      await tx.execute(sql`
        update turnover_task set state = 'done', accepted_at = (date + time '08:30') at time zone 'Europe/Lisbon',
          started_at = (date + time '11:20') at time zone 'Europe/Lisbon', done_at = (date + time '13:05') at time zone 'Europe/Lisbon',
          done_by = assignee_id, duration_actual_minutes = 105 where id = ${t.id}`);
    else if (who.name === "Ana Marques") await ops.setState(t.id, "accepted");
  }
}

/** Those who clean get a password; the owner of the garden house gets into the portal. */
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
        where g.org_id = ${orgId} and g.subject_id = u.id and g.role_key = 'cleaner' and u.email is not null and u.password_hash is null returning u.name, u.email`,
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
