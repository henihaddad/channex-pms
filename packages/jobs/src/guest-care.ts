import { forgottenUntil, isKeepMonths, type Clock, type Crypto, type Id } from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  dropGuestsOfNothing,
  forgetGuests,
  forgetPassersBy,
  guestsToForget,
  holdGuests,
  joinAlike,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { eachOrg } from "./each-org.js";

export interface GuestCareDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

/**
 * People who came in twice at the same moment become one, and guest rows no booking and no
 * conversation needs any more go (spec 03 §3.5a). Only where somebody booked in the last days.
 * Answers how many rows went.
 */
export async function tidyGuests({ db, clock, crypto, log }: GuestCareDeps): Promise<number> {
  const lately = new Date(clock.now().epochMilliseconds - 2 * 86_400_000).toISOString();
  const orgs = await withoutTenant(db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from guest where created_at >= ${lately}::timestamptz`,
    ),
  );
  const gone = await eachOrg(
    log,
    "guests.tidy",
    orgs.map((o) => o.id),
    (orgId) =>
      asSystem(db, orgId, async (tx) => {
        await joinAlike({ tx, orgId, crypto });
        return dropGuestsOfNothing({ tx });
      }),
  );
  return gone.reduce((all, n) => all + n, 0);
}

/** Guests in one transaction, and in one night: twenty years of them are gone in a few nights. */
const AT_ONCE = 100;
const A_NIGHT = 5_000;

/**
 * Whoever was last heard of longer ago than their host keeps guests is forgotten (GST-6, spec 13
 * §13.4), and what people wrote who never became one goes with the same age. An organization that
 * is closing is left alone: its export has to be whole, and all of it goes after that. Answers how
 * many guests, conversations and reviews went.
 */
export async function forgetOldGuests(deps: GuestCareDeps): Promise<number> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: Id; months: number }>(
      tx,
      sql`select id, (settings->>'guests_kept_months')::int as months from organization
          where settings->>'guests_kept_months' ~ '^[0-9]{1,3}$' and state <> 'offboarding' order by id`,
    ),
  );
  const kept = new Map(orgs.filter((o) => isKeepMonths(o.months)).map((o) => [o.id, o.months]));
  const gone = await eachOrg(deps.log, "guests.forget", [...kept.keys()], (orgId) =>
    forgetIn(deps, orgId as Id, kept.get(orgId as Id)!),
  );
  return gone.reduce((all, n) => all + n, 0);
}

async function forgetIn(deps: GuestCareDeps, orgId: Id, months: number): Promise<number> {
  const { db, clock, crypto } = deps;
  const at = clock.now().toString();
  const gone = { guests: 0, bookings: 0, messages: 0, notes: 0, reviews: 0, words: 0 };
  const part = async (tx: Tx): Promise<number> => {
    const today = (await portfolioToday(tx, orgId, clock)).toString();
    const until = forgottenUntil(today, months);
    const desk = { tx, orgId, crypto };
    const found = await guestsToForget(desk, { until, limit: AT_ONCE });
    await holdGuests(desk, found);
    // not whoever booked again or wrote until they were held
    const still = new Set(await guestsToForget(desk, { until, limit: AT_ONCE }));
    const due = found.filter((person) => still.has(person));
    const done = await forgetGuests(desk, due, at);
    gone.guests += due.length;
    gone.bookings += done.bookings;
    gone.messages += done.messages;
    gone.notes += done.notes;
    gone.reviews += done.reviews;
    if (found.length < AT_ONCE)
      gone.words += await forgetPassersBy(desk, { until, limit: A_NIGHT }, at);
    return found.length;
  };
  let persons = AT_ONCE;
  for (let n = 0; persons === AT_ONCE && n < A_NIGHT; n += persons)
    persons = await asSystem(db, orgId, part);
  if (gone.guests + gone.words === 0) return 0;
  // that it was done, and how much of it: never who
  await asSystem(db, orgId, (tx) =>
    new DrizzleAuditWriter(tx, (s) => crypto.sha256Hex(s)).append({
      orgId,
      actor: { type: "system", id: "retention.purge" },
      action: "guest:forget",
      subject: { kind: "organization", id: orgId },
      after: { months, ...gone },
      surface: "worker",
      occurredAt: at,
    }),
  );
  return gone.guests + gone.words;
}
