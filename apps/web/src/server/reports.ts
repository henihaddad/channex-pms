import {
  accountLanguage,
  LocalDate,
  periodRange,
  REPORT_KEYS,
  REPORTS,
  sortRows,
  type AccountLanguage,
  type ReportKey,
  type ReportTable,
} from "@pms/core";
import { rawRows, sql } from "@pms/db";
import {
  reportFile,
  reportsOverview,
  runReport,
  type ReportFile,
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
import { dayOfPage, dayOnClock } from "./portfolio-day";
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
  zone: string;
}

export async function placeOf(ctx: ActorCtx, propertyId: string | null): Promise<Place> {
  if (propertyId === null) {
    const { today, zone } = await dayOfPage(ctx, null);
    return { property: null, today: LocalDate.parse(today), zone };
  }
  const [property] = await rawRows<Listing>(
    ctx.tx,
    sql`select id, title, currency, timezone from property where id = ${propertyId}`,
  );
  if (!property) throw notFound();
  const { today, zone } = await dayOnClock(property.timezone);
  return { property, today: LocalDate.parse(today), zone };
}

export const mayRead = (ctx: ActorCtx, key: ReportKey): boolean => ctx.can(REPORTS[key].permission);

export interface ReportRead {
  key: ReportKey;
  address: ReportAddress;
  /** In the order the address asks for. */
  table: ReportTable;
  place: Place;
  language: AccountLanguage;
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
  const language = accountLanguage(ctx.locale);
  return {
    key,
    address,
    table: address.sort ? { ...table, rows: sortRows(table, address.sort, language) } : table,
    place,
    language,
    namesHidden: !names && (columns.includes("guest") || columns.includes("who")),
  };
}

/** The same report as a file, in the order and the language it was read in. */
export const fileOf = (r: ReportRead, format: ReportFormat): ReportFile =>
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
  language: AccountLanguage;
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
    language: accountLanguage(ctx.locale),
    listings: await listings(ctx),
    reports: REPORT_KEYS.filter((key) => mayRead(ctx, key)),
  };
}
