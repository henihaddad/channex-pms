import { getTranslations } from "next-intl/server";
import { LocalDate } from "@pms/core";
import { decimalToMinor } from "@/lib/amounts";
import { propertyOf, type Said } from "@/lib/report-address";
import { analytics } from "./analytics";
import { badRequest } from "./errors";
import { textOf } from "./fields";
import { portfolioDay } from "./portfolio-day";
import { propertyCurrency } from "./property-currency";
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
  const property = all.find((p) => p.id === asked) ?? all[0] ?? null;
  const thisYear = LocalDate.parse((await portfolioDay(ctx)).today).year;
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
  const [before, now] = [await revenue(year - 1, true), await revenue(year, false)];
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

/** What saving answers: that it is done, or which month cannot be read. */
export interface BudgetAnswer {
  ok?: string;
  error?: string;
  month?: string;
}

/** All twelve months at once: an empty one has no budget. */
export async function writeBudgets(ctx: ActorCtx, fd: FormData): Promise<BudgetAnswer> {
  const say = await getTranslations({ locale: ctx.locale, namespace: "reports.budgets" });
  const propertyId = textOf(fd, "propertyId");
  const currency = await propertyCurrency(ctx, propertyId);
  const year = textOf(fd, "year");
  if (!/^\d{4}$/.test(year)) throw badRequest("A year has four digits");
  const months = monthsOf(Number(year)).map((month) => ({
    month,
    roomRevenueMinor: decimalToMinor(textOf(fd, month), currency),
  }));
  const wrong = months.find((m) => m.roomRevenueMinor === undefined);
  if (wrong) return { error: say("unreadable", { currency }), month: wrong.month };
  await analytics(ctx).saveBudgets(
    propertyId,
    months.map((m) => ({ ...m, roomRevenueMinor: m.roomRevenueMinor ?? null })),
    ctx.userId,
  );
  return { ok: say("saved", { year }) };
}
