import {
  changeBps,
  kpis,
  weeklyOccupancy,
  type DateRange,
  type KpiSet,
  type LocalDate,
  type WeekOccupancy,
} from "@pms/core";
import { DrizzleAnalyticsRepository, type Tx } from "@pms/db";
import { dashboardKpis, type DashboardKpis } from "./analytics.js";
import { lastYearOf } from "./reports.js";

/** One listing among the others. */
export interface PropertyNumbers {
  id: string;
  title: string;
  kpis: KpiSet;
  /** Its revenue against the same days a year earlier; null where it was not there all along. */
  changeBps: number | null;
  budgetMinor: number | null;
}

/**
 * The front page of Reports (spec 11 §11.2): the dictionary's KPIs of a period against the days
 * before it, occupancy of the last thirteen weeks, revenue by channel, and the listings next to
 * each other. Everything comes from the same rollups as every other screen, so the tiles agree with
 * the reports they lead to.
 */
export interface ReportsOverview {
  period: DateRange;
  kpis: DashboardKpis;
  weeks: WeekOccupancy[];
  /** The listings with this currency, the one that earned most first. */
  properties: PropertyNumbers[];
}

export async function reportsOverview(
  tx: Tx,
  orgId: string,
  f: {
    today: LocalDate;
    period: DateRange;
    propertyIds: string[] | null;
    currency?: string | null;
  },
): Promise<ReportsOverview> {
  const facts = new DrizzleAnalyticsRepository(tx, orgId);
  const span = { from: f.period.start.toString(), to: f.period.end.toString() };
  const numbers = await dashboardKpis(tx, orgId, {
    ...span,
    propertyIds: f.propertyIds,
    currency: f.currency ?? null,
  });
  // thirteen whole ISO weeks ending with the current one; nights of every currency are nights
  const monday = f.today.minusDays(f.today.dayOfWeek - 1);
  const daily = await facts.facts({
    from: monday.minusDays(12 * 7).toString(),
    to: monday.plusDays(7).toString(),
    by: "day",
    propertyIds: f.propertyIds,
  });
  const scope = { ...span, propertyIds: f.propertyIds, currency: numbers.currency };
  const then = await lastYearOf(facts, scope);
  const properties = (await facts.league(span.from, span.to, scope)).map((p) => {
    const own = kpis(p.facts);
    return {
      id: p.propertyId,
      title: p.title,
      kpis: own,
      changeBps: changeBps(own.roomRevenueMinor, then.get(p.propertyId) ?? null),
      budgetMinor: p.budgetRoomRevenueMinor,
    };
  });
  return {
    period: f.period,
    kpis: numbers,
    weeks: weeklyOccupancy(daily.map((d) => ({ ...d, date: d.key }))),
    properties: properties.sort((a, b) => b.kpis.roomRevenueMinor - a.kpis.roomRevenueMinor),
  };
}
