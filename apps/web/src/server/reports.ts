import {
  LocalDate,
  periodRange,
  REPORT_KEYS,
  reportLanguage,
  REPORTS,
  sortRows,
  type ReportKey,
  type ReportLanguage,
  type ReportTable,
} from "@pms/core";
import { rawRows, sql } from "@pms/db";
import {
  reportFile,
  reportsOverview,
  runReport,
  type ReportFormat,
  type ReportsOverview,
} from "@pms/jobs";
import {
  overviewAddress,
  propertyOf,
  reportAddress,
  type OverviewAddress,
  type ReportAddress,
  type Said,
} from "@/lib/report-address";
import { container } from "./container";
import { forbidden, notFound } from "./errors";
import { portfolioDay } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/**
 * Reports for people, for files and for assistants (spec 11 §11.3; personas: portfolio manager,
 * bookkeeper, revenue manager, front desk). Whoever asks passes the same three checks here: the
 * report's own permission, the listing is one of theirs, and names only for those who may read them.
 */

export interface Listing {
  id: string;
  title: string;
  currency: string;
  timezone: string;
}

export const listings = (ctx: ActorCtx): Promise<Listing[]> =>
  rawRows<Listing>(
    ctx.tx,
    sql`select id, title, currency, timezone from property where archived_at is null order by title, id`,
  );

/** What a report is about, and which day it is there. */
export interface Place {
  property: Listing | null;
  today: LocalDate;
  timezone: string;
}

export async function placeOf(ctx: ActorCtx, propertyId: string | null): Promise<Place> {
  if (!propertyId) {
    const { today, timezone } = await portfolioDay(ctx);
    return { property: null, today: LocalDate.parse(today), timezone };
  }
  const [property] = await rawRows<Listing>(
    ctx.tx,
    sql`select id, title, currency, timezone from property where id = ${propertyId}`,
  );
  if (!property) throw notFound();
  const { clock } = await container();
  return { property, today: clock.today(property.timezone), timezone: property.timezone };
}

export const mayRead = (ctx: ActorCtx, key: ReportKey): boolean => ctx.can(REPORTS[key].permission);

export interface ReportRead {
  key: ReportKey;
  address: ReportAddress;
  /** In the order the address asks for. */
  table: ReportTable;
  place: Place;
  language: ReportLanguage;
  /** The report has guests in it, and the reader may not see who they are. */
  namesHidden: boolean;
}

export async function readReport(ctx: ActorCtx, key: ReportKey, said: Said): Promise<ReportRead> {
  const { permission, columns } = REPORTS[key];
  if (!ctx.can(permission)) throw forbidden(permission, "financial");
  const place = await placeOf(ctx, propertyOf(said));
  const address = reportAddress(key, said, place.today);
  const names = ctx.can("booking:read_pii");
  const table = await runReport(ctx.tx, ctx.orgId, (await container()).crypto, {
    key,
    period: address.period,
    propertyId: address.propertyId,
    today: place.today,
    names,
  });
  const language = reportLanguage(ctx.locale);
  return {
    key,
    address,
    table: address.sort ? { ...table, rows: sortRows(table, address.sort, language) } : table,
    place,
    language,
    namesHidden: !names && columns.includes("guest"),
  };
}

/** The same report as a file, in the order and the language it was read in. */
export const fileOf = (r: ReportRead, format: ReportFormat) =>
  reportFile(r.table, format, r.language, {
    period: r.address.period,
    property: r.place.property?.title ?? null,
    madeOn: r.place.today.toString(),
  });

export interface OverviewRead {
  address: OverviewAddress;
  place: Place;
  numbers: ReportsOverview;
  /** The next three months as they are booked now ("Booked ahead"). */
  ahead: ReportTable;
  language: ReportLanguage;
  listings: Listing[];
  /** The reports this reader may open. */
  reports: ReportKey[];
}

/** The front page of Reports: the numbers of one stretch, and where everything else is. */
export async function readOverview(ctx: ActorCtx, said: Said): Promise<OverviewRead> {
  const place = await placeOf(ctx, propertyOf(said));
  const { today } = place;
  const address = overviewAddress(said, today);
  const { propertyId } = address;
  return {
    address,
    place,
    numbers: await reportsOverview(ctx.tx, ctx.orgId, {
      today,
      period: address.period,
      propertyIds: propertyId ? [propertyId] : null,
      currency: address.currency,
    }),
    ahead: await runReport(ctx.tx, ctx.orgId, (await container()).crypto, {
      key: "pace_pickup",
      period: periodRange("next_90", today),
      propertyId,
      today,
      names: false,
    }),
    language: reportLanguage(ctx.locale),
    listings: await listings(ctx),
    reports: REPORT_KEYS.filter((key) => mayRead(ctx, key)),
  };
}
