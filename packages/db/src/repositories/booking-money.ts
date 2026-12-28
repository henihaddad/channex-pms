import { sql, type SQL } from "drizzle-orm";

/**
 * The SQL twins of core's money definitions (spec 08 §8.9): `countsFor` and `bookingBalance`. Any
 * query that says what a guest has paid or owes is built from these, so that a list, a report, a
 * message and the guest's own page can never disagree. A test holds the two against each other.
 */

/** What payment row `alias` adds to what the guest has paid. */
export const countsForSql = (alias: string) =>
  sql.raw(
    `(case when ${alias}.state = 'captured' then ${alias}.amount_minor when ${alias}.state = 'refunded' then least(${alias}.amount_minor, 0) else 0 end)`,
  );

/** Folio lines of kind `room` on the folios of booking `b` (posted at the daily close). */
export const roomChargesSql = (b = "b") =>
  sql`coalesce((select sum(l.amount_minor) from folio_line l join folio f on f.id = l.folio_id where f.booking_id = ${sql.raw(b)}.id and l.kind = 'room'), 0)`;

/** Every other line: extras, taxes, fees, discounts. */
export const otherChargesSql = (b = "b") =>
  sql`coalesce((select sum(l.amount_minor) from folio_line l join folio f on f.id = l.folio_id where f.booking_id = ${sql.raw(b)}.id and l.kind <> 'room'), 0)`;

/** What the guest has paid, less what was given back. */
export const paidSql = (b = "b") =>
  sql`coalesce((select sum(${countsForSql("pm")}) from payment pm join folio f on f.id = pm.folio_id where f.booking_id = ${sql.raw(b)}.id), 0)`;

/**
 * What of the price is for rooms whose guests never came (spec 08 §8.10): their nights, or all of it
 * when nobody came.
 */
export const unusedSql = (b = "b") => {
  const at = sql.raw(b);
  return sql`(case when exists (select 1 from stay_state ns where ns.booking_id = ${at}.id and ns.state = 'no_show')
    then coalesce((select case when bool_and(d.status = 'no_show') then ${at}.total_amount_minor
          else sum(d.amount_minor) filter (where d.status = 'no_show') end
        from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = ${at}.id), 0)
    else 0 end)`;
};

/** Everything the guest is charged for here: the room from the moment of booking, unless a channel collects it. */
export const billSql = (b = "b") => {
  const at = sql.raw(b);
  return sql`((case when ${at}.payment_collect = 'ota' then 0 when ${at}.status = 'cancelled' then ${roomChargesSql(b)} else greatest(${at}.total_amount_minor - ${unusedSql(b)}, ${roomChargesSql(b)}) end) + ${otherChargesSql(b)})`;
};

/** What the guest of booking `b` owes the host; negative when the host owes them. */
export const balanceSql = (b = "b") => sql`(${billSql(b)} - ${paidSql(b)})`;

/**
 * Whether what booking `b` still owes should be here by `today` (a property-local date): the fee of
 * a cancelled stay, a guest who has arrived, an instalment whose day has come. Until then an open
 * balance is nothing to worry about.
 */
export const dueByNowSql = (today: string, b = "b") => {
  const at = sql.raw(b);
  return sql`(${at}.status = 'cancelled' or ${at}.arrival_date <= ${today}::date or exists (select 1 from payment_schedule ps where ps.booking_id = ${at}.id and ps.state in ('scheduled', 'failed') and ps.due_on <= ${today}::date))`;
};

/**
 * Whether somebody here has to give the damage deposit of booking `b` back: it is in cash and its day
 * has come, or the card processor refused to return it. The others go back by themselves.
 */
export const depositWaitsSql = (today: string | SQL, b = "b") =>
  sql`exists (select 1 from deposit d where d.booking_id = ${sql.raw(b)}.id and d.state = 'held'
        and (d.last_error is not null or (d.how = 'cash' and (d.return_on <= ${today}::date or ${sql.raw(b)}.status = 'cancelled'))))`;
