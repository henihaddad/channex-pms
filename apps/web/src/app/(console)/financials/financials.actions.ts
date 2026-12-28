"use server";

import {
  financialOverview,
  moneyQueue,
  transactions,
  type FinancialOverview,
  type MoneyQueue,
  type TransactionFilter,
  type TransactionList,
  type TransactionRow,
} from "@pms/jobs";
import { rawRows, sql } from "@pms/db";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";

export type { FinancialOverview, MoneyQueue, TransactionRow };

/** Spec 11 §11.6: what money needs from a person today, composed in `@pms/jobs`. */
export const loadFinancials = withPermission<[], MoneyQueue>(
  "statement:read",
  { scope: "organization", audit: false },
  async (ctx) => moneyQueue(await container(), ctx.tx, ctx.orgId),
);

/** Spec 11 §11.5b: this month's money, revenue by month and the latest transactions. */
export const loadFinancialOverview = withPermission<[], FinancialOverview>(
  "statement:read",
  { scope: "organization", audit: false },
  async (ctx) => financialOverview(await container(), ctx.tx, ctx.orgId),
);

/** Every payment, refund, expense and owner payout that fits, newest first, and what they add up to. */
export const loadTransactions = withPermission<
  [TransactionFilter],
  TransactionList & { listings: Array<{ id: string; title: string }>; today: string }
>("statement:read", { scope: "organization", audit: false }, async (ctx, filter) => {
  const c = await container();
  return {
    ...(await transactions(c, ctx.tx, ctx.orgId, filter)),
    listings: await rawRows<{ id: string; title: string }>(
      ctx.tx,
      sql`select id, title from property order by title, id`,
    ),
    today: c.clock.today("UTC").toString(),
  };
});
