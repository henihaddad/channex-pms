import {
  matchListings,
  parseRateImportCsv,
  planRateImport,
  type CsvParseResult,
  type RateImportPlan,
  type RateImportRow,
  type RefusedRow,
  type RestrictionValues,
  type UnreadLine,
} from "@pms/core";
import {
  DrizzlePropertyRepository,
  DrizzleRateImportRepository,
  rawRows,
  sql,
  type RateImportSettings,
} from "@pms/db";
import { horizonEnd, nightsNow, writeReversibly } from "./ari";
import { container } from "./container";
import { listingToday } from "./portfolio-day";
import type { ActorCtx } from "./with-permission";

/** The first lines of a list that may be a year long, and how long it is. */
export interface Some<T> {
  count: number;
  first: T[];
}

/** What a file with prices would change, or has changed (spec 06 §6.7). */
export interface RateFileAnswer {
  problems: CsvParseResult["problems"];
  unread: Some<UnreadLine>;
  /** The file's own names of the columns that were read. */
  columns: string[];
  /** The rate plan each listing of the file goes to, and those nobody has matched yet. */
  matched: Array<{ listing: string; plan: string }>;
  unmatched: string[];
  /** Nights that change, and how the first of them do. */
  changes: Some<{
    date: string;
    plan: string;
    before: RestrictionValues;
    after: RestrictionValues;
  }>;
  /** Outside the price limits: left out, or written because a person said so (YR-2, BULK-4). */
  refused: Some<RefusedRow>;
  overridden: number;
  /** Priced by hand a short while ago (YR-5): left alone, or replaced because a person said so. */
  held: number;
  replaced: number;
  /** Nights that are over, or that the calendar does not hold yet. */
  outside: number;
  /** Set once the prices are written: what takes them back. */
  undoId: string | null;
}

/** What somebody decided about what they were shown, and whether it is to be written now. */
export interface HowToImport {
  override: boolean;
  replaceHeld: boolean;
  apply: boolean;
}

/** What a host calls a rate plan: by its room too, where every room has a "Standard". */
export function planNames(
  plans: ReadonlyArray<{ id: string; title: string; room: string }>,
): Map<string, string> {
  const rooms = new Set(plans.map((p) => p.room));
  return new Map(
    plans.map((p) => [p.id, rooms.size > 1 ? `${p.room} · ${p.title}` : p.title] as const),
  );
}

const some = <T>(all: readonly T[], n: number): Some<T> => ({
  count: all.length,
  first: all.slice(0, n),
});

/**
 * A file with prices, through the same path, undo record and push queue as a bulk edit. Local prices
 * stay the authority (rule 6): the file is a proposal, and the limits refuse rather than clamp.
 */
export async function importRateFile(
  ctx: ActorCtx,
  propertyId: string,
  text: string,
  how: HowToImport,
): Promise<RateFileAnswer> {
  // a plan that follows another one takes its prices from there, never from a file
  const plans = await rawRows<{ id: string; title: string; room: string; currency: string }>(
    ctx.tx,
    sql`select rp.id, rp.title, rt.title as room, p.currency from property p
        join rate_plan rp on rp.property_id = p.id join room_type rt on rt.id = rp.room_type_id
        where p.id = ${propertyId} and rp.archived_at is null and rp.parent_rate_plan_id is null`,
  );
  const file = parseRateImportCsv(text, plans[0]?.currency ?? "EUR");
  const settings = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(propertyId);
  const listings = [...new Set(file.rows.map((r) => r.listingRef))].sort((a, b) =>
    a.localeCompare(b),
  );
  const mapping = matchListings(listings, plans, settings.mapping);
  const plan = await planned(ctx, propertyId, file.rows, mapping, settings, how);
  const undoId =
    how.apply && plan.cellCount > 0
      ? await writeReversibly(ctx, propertyId, {
          changes: plan.changes,
          inverse: plan.inverse,
          source: "rate_import",
          input: { kind: "rate_import", rows: plan.cellCount, guardRails: settings.guardRails },
        })
      : null;
  const names = planNames(plans);
  const called = (id: string | undefined): string => names.get(id ?? "") ?? "";
  return {
    problems: file.problems,
    unread: some(file.unread, 5),
    columns: Object.values(file.columns),
    matched: listings
      .filter((l) => l !== "" && mapping.has(l))
      .map((l) => ({ listing: l, plan: called(mapping.get(l)) })),
    unmatched: listings.filter((l) => !mapping.has(l)),
    changes: {
      count: plan.cellCount,
      first: plan.samples.map(({ ratePlanId, ...x }) => ({ ...x, plan: called(ratePlanId) })),
    },
    refused: some(plan.refused, 5),
    overridden: plan.overridden.length,
    held: plan.held.length,
    replaced: plan.replaced.length,
    outside: plan.outsideHorizon.length,
    undoId,
  };
}

async function planned(
  ctx: ActorCtx,
  propertyId: string,
  rows: readonly RateImportRow[],
  mapping: ReadonlyMap<string, string>,
  { guardRails, holdHours }: Pick<RateImportSettings, "guardRails" | "holdHours">,
  { override, replaceHeld, apply }: HowToImport,
): Promise<RateImportPlan> {
  const today = await listingToday(ctx, propertyId);
  const ratePlanIds = [...new Set(mapping.values())];
  let from = today;
  let to = today;
  for (const { date } of rows) {
    if (date < from) from = date;
    if (date > to) to = date;
  }
  const current = await nightsNow(ctx, propertyId, { ratePlanIds, from, to }, apply);
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  return planRateImport(
    {
      rows,
      mapping,
      guardRails,
      holdHours,
      override,
      replaceHeld,
      today,
      nowIso: (await container()).clock.now().toString(),
      horizonEnd: (await horizonEnd(ctx, propertyId)) ?? today,
      manualEditedAt: await repo.manualEditedAt(ratePlanIds, from, to),
    },
    current,
  );
}
