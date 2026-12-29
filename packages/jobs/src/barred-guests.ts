import {
  barredGuestBooked,
  barredGuestRefused,
  LocalDate,
  REFUSED_IS_NEWS_DAYS,
  turnedAway,
  type AlertType,
  type Booker,
  type Clock,
  type Crypto,
} from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleGuestRepository,
  listingToday,
  portfolioToday,
  rawRows,
  sql,
  type Tx,
} from "@pms/db";

const BOOKED = ["barred_guest_booked"] as const satisfies readonly AlertType[];
const REFUSED = ["barred_guest_refused"] as const satisfies readonly AlertType[];

export interface BarredGuestDeps {
  clock: Clock;
  crypto: Crypto;
}

/**
 * An alert for every stay to come of a guest the host does not want back, and none any more for one
 * that is off (spec 08 GST-5). It runs with every change of a booking and with whatever the host says
 * about a guest, so it stops at once where nobody is unwanted.
 */
export async function watchBarredGuests(
  tx: Tx,
  orgId: string,
  { clock, crypto }: BarredGuestDeps,
): Promise<{ raised: number; resolved: number }> {
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  const guests = new DrizzleGuestRepository(tx, orgId, crypto);
  const barred = await guests.barred();
  if (barred.length === 0 && !(await alerts.hasLiveAlert([...BOOKED, ...REFUSED])))
    return { raised: 0, resolved: 0 };
  const today = await portfolioToday(tx, orgId, clock);
  // whoever has closed one has decided to host them
  const decided = await alerts.closedByPerson(BOOKED);
  const coming = (await guests.barredToCome(clock.now().toString(), barred))
    .filter((stay) => !decided.has(stay.bookingId))
    .map((stay) => barredGuestBooked(stay));
  const raised = await alerts.raise(coming, today.toString());
  const persons = new Set(barred.map((g) => g.person));
  const news = [...(await alerts.standing(REFUSED))]
    .filter(([person, { params }]) => {
      const tried = LocalDate.parse(String(params?.["on"]));
      return persons.has(person) && tried.daysUntil(today) <= REFUSED_IS_NEWS_DAYS;
    })
    .map(([person]) => person);
  return {
    raised,
    resolved:
      (await alerts.resolveStale(
        "barred_guest_booked",
        coming.map((a) => a.key),
      )) + (await alerts.resolveStale("barred_guest_refused", news)),
  };
}

/**
 * Whether the host's own page takes this guest. When not, the host hears that one tried: the page
 * says to nobody why, so an honest guest who is mistaken for another has to be able to write.
 */
export async function takesGuest(
  tx: Tx,
  orgId: string,
  { clock, crypto }: BarredGuestDeps,
  booker: Booker,
  stay: { propertyId: string; arrivalDate: string; departureDate: string },
): Promise<boolean> {
  const found = await new DrizzleGuestRepository(tx, orgId, crypto).notWanted(booker);
  if (!found || !turnedAway(found.by)) return true;
  const [property] = await rawRows<{ title: string }>(
    tx,
    sql`select title from property where id = ${stay.propertyId}`,
  );
  const tried = barredGuestRefused({
    ...stay,
    person: found.guest.person,
    propertyTitle: property!.title,
    on: (await listingToday(tx, stay.propertyId, clock)).toString(),
  });
  const today = (await portfolioToday(tx, orgId, clock)).toString();
  await new DrizzleAnalyticsRepository(tx, orgId).raise([tried], today);
  return false;
}
