"use server";

import {
  financialOverview,
  moneyQueue,
  movementPage,
  type FinancialOverview,
  type MoneyQueue,
  type MovementPage,
  type TransactionRow,
} from "@pms/jobs";
import { DrizzlePropertyRepository } from "@pms/db";
import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { movementFilter } from "./movement-filter";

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

const movementQuery = movementFilter.extend({ after: z.string().max(100).nullish().catch(null) });

/** Payments, refunds, expenses and owner payouts that a filter leaves, newest first, with their sums. */
export const loadTransactions = withPermission<
  [z.input<typeof movementQuery>],
  MovementPage & { homes: Array<{ id: string; title: string }> }
>(
  "statement:read",
  { scope: "organization", schema: movementQuery, audit: false },
  async (ctx, q) => ({
    ...(await movementPage(await container(), ctx.tx, movementQuery.parse(q))),
    homes: (await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list()).map((p) => ({
      id: p.id,
      title: p.title,
    })),
  }),
);
