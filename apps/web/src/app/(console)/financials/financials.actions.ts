"use server";

import {
  financialOverview,
  guestsOwing,
  moneyQueue,
  type FinancialOverview,
  type GuestsOwing,
  type MoneyQueue,
} from "@pms/jobs";
import type { Said } from "@/lib/report-address";
import { giveBackList, type GiveBackRow } from "@/server/booking-money";
import { container } from "@/server/container";
import { readTransactions, type TransactionsRead } from "@/server/transactions";
import { withPermission } from "@/server/with-permission";

export type { FinancialOverview, MoneyQueue };

/** Guests who should have paid by now, whose turn it is, and what happens next. */
export const loadGuestsOwing = withPermission<[], GuestsOwing>(
  "statement:read",
  { scope: "organization", audit: false },
  async (ctx) => guestsOwing(await container(), ctx.tx, ctx.orgId),
);

/** Money guests have to come from here, whatever it is for. */
export const loadGiveBack = withPermission<[], GiveBackRow[]>(
  "statement:read",
  { scope: "organization", audit: false },
  giveBackList,
);

/** What owners' money needs from a person today (spec 11 §11.5b), composed in `@pms/jobs`. */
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

/** Every movement of money the address of the page asks for (spec 11 FIN-9), the newest first. */
export const loadTransactions = withPermission<[Said], TransactionsRead>(
  "statement:read",
  { scope: "organization", audit: false },
  readTransactions,
);
