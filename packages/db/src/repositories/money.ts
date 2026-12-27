import { sql } from "drizzle-orm";

/**
 * What a row of `payment` adds to the money in hand, for a query over it: core's `moneyIn`,
 * once more in SQL. A refund is a row of its own with a negative amount; a payment that was
 * only marked refunded counts for nothing.
 */
export const moneyInSql = (alias: "p" | "pm" = "p") => {
  const a = sql.raw(alias);
  return sql`(case ${a}.state when 'captured' then ${a}.amount_minor when 'refunded' then least(${a}.amount_minor, 0) else 0 end)`;
};
