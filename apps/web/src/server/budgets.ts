import { LocalDate } from "@pms/core";
import { propertyOf, type Said } from "@/lib/report-address";
import { analytics } from "./analytics";
import { notFound } from "./errors";
import { portfolioToday } from "./portfolio-day";
import { listings, type Listing } from "./reports";
import type { ActorCtx } from "./with-permission";

/**
 * What a listing is meant to earn, month by month (spec 11 §11.2b; personas: portfolio manager,
 * bookkeeper): next to what it earned the year before, because that is what a budget is made from.
 */
export interface BudgetMonth {
  /** "2027-01" */
  month: string;
  /** In the same month of the year before; null when the listing was not here for all of it. */
  earnedMinor: number | null;
  /** Booked for this month until now. */
  bookedMinor: number;
  budgetMinor: number | null;
}

export interface BudgetYear {
  /** Null before the first listing. */
  property: Listing | null;
  listings: Listing[];
  year: number;
  thisYear: number;
  months: BudgetMonth[];
}

/** "2027-01" to "2027-12" */
const monthsOf = (year: number): string[] =>
  Array.from({ length: 12 }, (_, i) => `${String(year)}-${String(i + 1).padStart(2, "0")}`);

/** The year an address names, if it is one somebody plans or looks back at. */
function yearOf(text: string | undefined, thisYear: number): number {
  const year = /^\d{4}$/.test(text ?? "") ? Number(text) : thisYear;
  return Math.abs(year - thisYear) <= 5 ? year : thisYear;
}

export async function readBudgets(ctx: ActorCtx, said: Said): Promise<BudgetYear> {
  const all = await listings(ctx);
  const asked = propertyOf(said);
  const property = (asked ? all.find((p) => p.id === asked) : all[0]) ?? null;
  if (asked && !property) throw notFound();
  const thisYear = LocalDate.parse(await portfolioToday(ctx)).year;
  const year = yearOf(said.year, thisYear);
  const page = { property, listings: all, year, thisYear };
  if (!property) return { ...page, months: [] };
  const repo = analytics(ctx);
  const scope = { propertyIds: [property.id], currency: property.currency };
  const span = (y: number) => ({ from: `${String(y)}-01-01`, to: `${String(y + 1)}-01-01` });
  const revenue = async (y: number, wholeOnly: boolean) =>
    new Map(
      (await repo.facts({ ...span(y), by: "month", ...scope }))
        // a month it joined in is no measure for a budget
        .filter((f) => f.whole || !wholeOnly)
        .map((f) => [f.key, f.roomRevenueMinor]),
    );
  const before = await revenue(year - 1, true);
  const now = await revenue(year, false);
  const planned = new Map(
    (await repo.budgets({ ...span(year), ...scope })).map((b) => [b.month, b.roomRevenueMinor]),
  );
  return {
    ...page,
    months: monthsOf(year).map((month) => ({
      month,
      earnedMinor: before.get(`${String(year - 1)}${month.slice(4)}`) ?? null,
      bookedMinor: now.get(month) ?? 0,
      budgetMinor: planned.get(month) ?? null,
    })),
  };
}

/** The months of one listing, as they are from now on: one without an amount has no budget. */
export interface BudgetInput {
  propertyId: string;
  months: Array<{ month: string; roomRevenueMinor: number | null }>;
}

export const writeBudgets = (ctx: ActorCtx, i: BudgetInput): Promise<void> =>
  analytics(ctx).saveBudgets(i.propertyId, i.months, ctx.userId);
