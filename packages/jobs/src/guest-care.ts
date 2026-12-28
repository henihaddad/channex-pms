import { forgottenUntil, isKeepMonths, type Clock, type Crypto, type Id } from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  dropGuestsOfNothing,
  forgetGuests,
  forgetPassersBy,
  guestsToForget,
  joinAlike,
  portfolioZone,
  rawRows,
  sql,
  withoutTenant,
  type Db,
} from "@pms/db";

export interface GuestCareDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
}

/**
 * People who came in twice at the same moment become one, and guest rows no booking and no
 * conversation needs any more go (spec 03 §3.5a). Only where somebody booked in the last days.
 */
export async function tidyGuests({ db, clock, crypto }: GuestCareDeps): Promise<void> {
  const lately = new Date(clock.now().epochMilliseconds - 2 * 86_400_000).toISOString();
  const orgs = await withoutTenant(db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from guest where created_at >= ${lately}::timestamptz`,
    ),
  );
  for (const { id: orgId } of orgs)
    await asSystem(db, orgId, async (tx) => {
      await joinAlike({ tx, orgId, crypto });
      await dropGuestsOfNothing({ tx });
    });
}

/** Guests in one transaction, and in one night: twenty years of them are gone in a few nights. */
const AT_ONCE = 100;
const A_NIGHT = 5_000;

/**
 * Whoever was last heard of longer ago than their host keeps guests is forgotten (GST-6, spec 13
 * §13.4), and what people wrote who never became one goes with the same age. An organization that
 * is closing is left alone: its export has to be whole, and all of it goes after that.
 */
export async function forgetOldGuests(
  deps: GuestCareDeps,
): Promise<{ forgotten: number; words: number }> {
  const { db, clock, crypto } = deps;
  const all = { forgotten: 0, words: 0 };
  const orgs = await withoutTenant(db, (tx) =>
    rawRows<{ id: Id; months: number }>(
      tx,
      sql`select id, (settings->>'guests_kept_months')::int as months from organization
          where settings->>'guests_kept_months' ~ '^[0-9]{1,3}$' and state <> 'offboarding' order by id`,
    ),
  );
  for (const { id: orgId, months } of orgs) {
    if (!isKeepMonths(months)) continue;
    const at = clock.now().toString();
    const gone = { guests: 0, bookings: 0, messages: 0, notes: 0, reviews: 0, words: 0 };
    let persons = AT_ONCE;
    for (let n = 0; persons === AT_ONCE && n < A_NIGHT; n += persons)
      persons = await asSystem(db, orgId, async (tx) => {
        const until = forgottenUntil(clock.today(await portfolioZone(tx)).toString(), months);
        const desk = { tx, orgId, crypto };
        const due = await guestsToForget(desk, { until, limit: AT_ONCE });
        const done = await forgetGuests(desk, due, at);
        gone.guests += due.length;
        gone.bookings += done.bookings;
        gone.messages += done.messages;
        gone.notes += done.notes;
        gone.reviews += done.reviews;
        if (due.length < AT_ONCE)
          gone.words += await forgetPassersBy(desk, { until, limit: A_NIGHT }, at);
        return due.length;
      });
    if (gone.guests + gone.words === 0) continue;
    // that it was done, and how much of it: never who
    await asSystem(db, orgId, (tx) =>
      new DrizzleAuditWriter(tx, (s) => crypto.sha256Hex(s)).append({
        orgId,
        actor: { type: "system", id: "retention.purge" },
        action: "guest.forget",
        subject: { kind: "organization", id: orgId },
        after: { months, ...gone },
        surface: "worker",
        occurredAt: at,
      }),
    );
    all.forgotten += gone.guests;
    all.words += gone.words;
  }
  return all;
}
