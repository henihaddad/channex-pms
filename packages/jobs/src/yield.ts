import {
  Id,
  isManualRateSource,
  LocalDate,
  nightFacts,
  planRules,
  restoreCells,
  simulateRules,
  type AuditActor,
  type BasedRateCell,
  type Clock,
  type Crypto,
  type NightFacts,
  type PricingGuardRails,
  type PricingRule,
  type RuleChange,
  type RulePlan,
  type RuleSimulation,
  byText,
} from "@pms/core";
import {
  asSystem,
  DEFAULT_YIELD,
  DrizzleAuditWriter,
  DrizzlePropertyRepository,
  DrizzleYieldRepository,
  dueYieldProperties,
  withoutTenant,
  type Db,
  type RoomNight,
  type Tx,
  type YieldCell,
  type YieldPlan,
  type YieldProperty,
  type YieldSettings,
  type YieldSummary,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";

/** The rules price every night the calendar has; two years is more than any horizon. */
const HORIZON_DAYS = 730;
/** How far an "around this night" rule looks. */
const AROUND_DAYS = 7;
/** Listings read together, so a portfolio in one city adds the city up once. */
const BATCH = 25;

export interface YieldDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

/** Everything the rules read about one listing. */
export interface YieldView {
  property: YieldProperty;
  /** The listing's own day. */
  today: string;
  settings: YieldSettings;
  plans: YieldPlan[];
  cells: YieldCell[];
  /** `${ratePlanId}|${date}` → facts, for the nights still on sale. */
  facts: Map<string, NightFacts>;
  /** `${ratePlanId}|${date}` → when a person last priced the night. */
  manualEditedAt: Map<string, string>;
}

const usesCity = (rules: readonly PricingRule[]) =>
  rules.some(
    (r) => r.enabled && r.condition.kind === "occupancy" && r.condition.measure === "city",
  );

type Sum = { sellable: number; booked: number };
const byDate = (nights: readonly RoomNight[]): Map<string, Sum> => {
  const out = new Map<string, Sum>();
  for (const n of nights) {
    if (n.isWhole) continue; // its rooms are in the sum already
    const s = out.get(n.date) ?? { sellable: 0, booked: 0 };
    out.set(n.date, {
      sellable: s.sellable + n.sellable,
      booked: s.booked + Math.min(n.booked + n.taken, n.sellable),
    });
  }
  return out;
};

/** Load listings for the rules: the preview, the suggestion and the run all read this. */
export async function loadYieldViews(
  tx: Tx,
  orgId: string,
  propertyIds: readonly string[],
  clock: Clock,
  rules: readonly PricingRule[],
  days = HORIZON_DAYS,
  /** Adding a city up is the one costly question, so it is asked only when a rule needs it. */
  withCity = usesCity(rules),
): Promise<YieldView[]> {
  const repo = new DrizzleYieldRepository(tx, orgId);
  const properties = await repo.properties(propertyIds);
  if (properties.length === 0) return [];
  const ids = properties.map((p) => p.id);
  const todayOf = new Map(properties.map((p) => [p.id, clock.today(p.timezone).toString()]));
  const from = [...todayOf.values()].sort(byText)[0]!;
  const to = LocalDate.parse(from).plusDays(days).toString();
  const settings = await repo.settings(ids);
  const plans = await repo.plans(ids);
  const cells = await repo.cells(
    plans.map((p) => p.id),
    from,
    to,
  );
  const rooms = await repo.roomNights(
    ids,
    LocalDate.parse(from).minusDays(AROUND_DAYS).toString(),
    LocalDate.parse(to).plusDays(AROUND_DAYS).toString(),
  );
  const cities = withCity
    ? await repo.cityNights(
        properties.flatMap((p) => (p.city ? [p.city] : [])),
        from,
        to,
      )
    : new Map<string, Map<string, Sum>>();
  return properties.map((property) => {
    const today = todayOf.get(property.id)!;
    const mine = plans.filter((p) => p.propertyId === property.id);
    const planIds = new Set(mine.map((p) => p.id));
    const nights = rooms.filter((r) => r.propertyId === property.id);
    const facts = new Map<string, NightFacts>();
    const total = byDate(nights);
    const city = (property.city ? cities.get(property.city) : undefined) ?? new Map<string, Sum>();
    for (const roomTypeId of new Set(mine.map((p) => p.roomTypeId))) {
      const roomType = nights.flatMap((n) =>
        n.roomTypeId === roomTypeId && n.available !== null
          ? [{ ...n, available: n.available }]
          : [],
      );
      const onSale = new Set(roomType.filter((n) => n.available > 0).map((n) => n.date));
      for (const f of nightFacts({ today, roomType, property: total, city }))
        if (onSale.has(f.date))
          for (const p of mine) if (p.roomTypeId === roomTypeId) facts.set(`${p.id}|${f.date}`, f);
    }
    const own = cells.filter((c) => planIds.has(c.ratePlanId) && c.date >= today);
    return {
      property,
      today,
      settings: settings.get(property.id) ?? { propertyId: property.id, ...DEFAULT_YIELD },
      plans: mine,
      cells: own,
      facts,
      manualEditedAt: new Map(
        own
          .filter((c) => isManualRateSource(c.source))
          .map((c) => [`${c.ratePlanId}|${c.date}`, c.updatedAt] as const),
      ),
    };
  });
}

/** Limits of a plan: its own lowest and highest price, else the listing's. */
export function planRails(view: Pick<YieldView, "property" | "plans">) {
  const limits = new Map(view.plans.map((p) => [p.id, p]));
  return (ratePlanId: string): PricingGuardRails => {
    const p = limits.get(ratePlanId);
    return {
      floorMinor: p?.floorMinor ?? view.property.rails.floorMinor ?? null,
      ceilingMinor: p?.ceilingMinor ?? view.property.rails.ceilingMinor ?? null,
      maxChangeBps: view.property.rails.maxChangeBps ?? null,
    };
  };
}

/** What the rules would do to a listing right now. */
export function planYield(
  view: YieldView,
  rules: readonly PricingRule[],
  nowIso: string,
): RulePlan {
  return planRules({
    propertyId: view.property.id,
    rules,
    cells: view.cells,
    facts: view.facts,
    railsFor: planRails(view),
    roundTo: view.property.roundTo,
    manualEditedAt: view.manualEditedAt,
    holdHours: view.settings.holdHours,
    nowIso,
  });
}

export interface YieldRun {
  propertyId: string;
  applied: boolean;
  summary: YieldSummary;
  /** The reversible operation, when prices were written. */
  operationId: string | null;
}

export interface YieldActor {
  sha256Hex: (s: string) => string;
  /** Absent for a scheduled run: the audit log then names the rules as the actor (YR-7). */
  user?: { id: string };
  surface: string;
}

const summarise = (plan: RulePlan, nights: number): YieldSummary => ({
  nights,
  raised: plan.raised,
  lowered: plan.lowered,
  minStay: plan.minStayChanged,
  upliftMinor: plan.upliftMinor,
  held: plan.held,
  stopped: plan.stopped,
});

/**
 * One listing: write what the rules say, or (while it only asks for suggestions, YR-4) keep the
 * numbers for the person who decides. `apply` is that person pressing the button.
 */
export async function runYield(
  tx: Tx,
  orgId: string,
  view: YieldView,
  rules: readonly PricingRule[],
  clock: Clock,
  by: YieldActor,
  apply = false,
): Promise<YieldRun | null> {
  const repo = new DrizzleYieldRepository(tx, orgId);
  const propertyId = view.property.id;
  if (!(await repo.lock(propertyId))) return null;
  // read again under the lock: somebody may have switched the rules off since the view was loaded
  const settings = (await repo.settings([propertyId])).get(propertyId);
  if (!settings || settings.mode === "off") return null;
  const at = clock.now().toString();
  const plan = planYield(view, rules, at);
  const record = (summary: YieldSummary) =>
    repo.recordRun(propertyId, { at, seenDueAt: view.settings.dueAt, summary });
  if (plan.relabels.length > 0) await repo.relabel(plan.relabels);
  if ((settings.mode !== "auto" && !apply) || plan.changes.length === 0) {
    const summary = summarise(plan, plan.changes.length);
    await record(summary);
    return { propertyId, applied: false, summary, operationId: null };
  }
  const operationId = await writeChanges(tx, orgId, view, plan.changes, clock, by);
  const summary = summarise(plan, plan.changes.length);
  // what is kept with the listing is what is still waiting, and nothing is
  await record({ ...summary, nights: 0, raised: 0, lowered: 0, minStay: 0, upliftMinor: 0 });
  return { propertyId, applied: true, summary, operationId };
}

/**
 * The same path as every other price change (rule 6): local cells, derived plans, one reversible
 * operation, a queued push, and an audit entry naming the rules and their versions (YR-7).
 */
async function writeChanges(
  tx: Tx,
  orgId: string,
  view: YieldView,
  changes: readonly RuleChange[],
  clock: Clock,
  by: YieldActor,
): Promise<string | null> {
  const propertyId = view.property.id;
  const read = new Map(view.cells.map((c) => [`${c.ratePlanId}|${c.date}`, c]));
  const written = new Set(
    (
      await new DrizzleYieldRepository(tx, orgId).write(
        changes.map((c) => ({
          ratePlanId: c.ratePlanId,
          date: c.date,
          version: read.get(`${c.ratePlanId}|${c.date}`)?.version ?? 0,
          values: c.values,
          basis: c.basis,
        })),
      )
    ).map((w) => `${w.ratePlanId}|${w.date}`),
  );
  const done = changes.filter((c) => written.has(`${c.ratePlanId}|${c.date}`));
  if (done.length === 0) return null;
  const properties = new DrizzlePropertyRepository(tx, orgId);
  await properties.rederive(propertyId, done);
  const rules = new Map<string, { id: string; version: number; name: string }>();
  for (const c of done)
    for (const s of c.basis?.steps ?? [])
      rules.set(`${s.ruleId}@${String(s.version)}`, {
        id: s.ruleId,
        version: s.version,
        name: s.name,
      });
  const operationId = Id.next();
  await properties.insertBulkOperation({
    id: operationId,
    propertyId,
    input: { kind: "yield_rule", rules: [...rules.values()] },
    cellCount: done.length,
    inverse: done.map((c): BasedRateCell => {
      const source = read.get(`${c.ratePlanId}|${c.date}`)?.source;
      return {
        ratePlanId: c.ratePlanId,
        date: c.date,
        values: previous(c),
        basis: c.before.basis,
        ...(source && !isManualRateSource(source) ? { source } : {}),
      };
    }),
    ...(by.user ? { createdBy: by.user.id } : {}),
  });
  const now = clock.now();
  await queueAriPush(tx, orgId, propertyId, now.epochMilliseconds, "yield_rule");
  const actor: AuditActor = by.user
    ? { type: "user", id: by.user.id }
    : { type: "automation", id: "yield_rule" };
  await new DrizzleAuditWriter(tx, by.sha256Hex).append({
    orgId: orgId as Id,
    actor,
    action: "ari:yield_rule",
    subject: { kind: "property", id: propertyId },
    after: {
      operationId,
      rules: [...rules.values()],
      nights: done.map((c) => ({ ratePlanId: c.ratePlanId, date: c.date, ...c.after })),
    },
    surface: by.surface,
    occurredAt: now.toString(),
  });
  return operationId;
}

/** The value each changed field had, which is what an undo writes back. */
function previous(c: RuleChange): BasedRateCell["values"] {
  return {
    ...(c.values.rate === undefined ? {} : { rate: c.before.rate }),
    ...(c.values.rates === undefined || !c.before.rates ? {} : { rates: c.before.rates }),
    ...(c.values.minStay === undefined ? {} : { minStay: c.before.minStay }),
  };
}

/**
 * The kill switch (YR-6). `restore` gives every night its own price back; otherwise the prices on
 * sale stay and become the listing's own. Waits for a run in progress, so nothing is written
 * after the switch.
 */
export async function switchYieldOff(
  tx: Tx,
  orgId: string,
  propertyIds: readonly string[],
  clock: Clock,
  by: YieldActor,
  restore: boolean,
): Promise<{ nights: number }> {
  const repo = new DrizzleYieldRepository(tx, orgId);
  let nights = 0;
  for (const id of [...propertyIds].sort(byText)) await repo.lock(id, true);
  await repo.setMode(propertyIds, "off");
  for (const view of await loadYieldViews(tx, orgId, propertyIds, clock, [])) {
    if (restore) {
      const changes = restoreCells(view.cells);
      await writeChanges(tx, orgId, view, changes, clock, by);
      nights += changes.length;
    } else {
      const ruled = view.cells.filter((c) => c.basis && !c.basis.pinned);
      await repo.relabel(
        ruled.map((c) => ({ ratePlanId: c.ratePlanId, date: c.date, basis: null })),
      );
      nights += ruled.length;
    }
  }
  return { nights };
}

/** The last 90 days as the rules would have priced them, per base plan's room type (YR-3). */
export async function simulateYield(
  tx: Tx,
  orgId: string,
  propertyId: string,
  rules: readonly PricingRule[],
  clock: Clock,
  days = 90,
): Promise<RuleSimulation | null> {
  const repo = new DrizzleYieldRepository(tx, orgId);
  const [property] = await repo.properties([propertyId]);
  if (!property) return null;
  const plans = await repo.plans([propertyId]);
  const railsOf = planRails({ property, plans });
  const to = clock.today(property.timezone).minusDays(1);
  const from = to.minusDays(days - 1);
  const rooms = await repo.roomNights([propertyId], from.toString(), to.toString());
  const total: RuleSimulation = {
    soldNights: 0,
    changed: 0,
    raisedMinor: 0,
    loweredMinor: 0,
    emptyNights: 0,
    emptyOffered: 0,
    emptyAverageCutBps: 0,
  };
  let cut = 0;
  for (const roomTypeId of new Set(plans.map((p) => p.roomTypeId))) {
    const plan = plans.find((p) => p.roomTypeId === roomTypeId)!;
    const r = simulateRules({
      propertyId,
      rules,
      sold: await repo.soldNights(propertyId, roomTypeId, from.toString(), to.toString()),
      sellable: new Map(
        rooms
          .filter((n) => n.roomTypeId === roomTypeId)
          .map((n) => [n.date, Math.max(0, n.sellable - n.taken)]),
      ),
      rails: railsOf(plan.id),
      roundTo: property.roundTo,
    });
    total.soldNights += r.soldNights;
    total.changed += r.changed;
    total.raisedMinor += r.raisedMinor;
    total.loweredMinor += r.loweredMinor;
    total.emptyNights += r.emptyNights;
    total.emptyOffered += r.emptyOffered;
    cut += r.emptyAverageCutBps * r.emptyOffered;
  }
  if (total.emptyOffered > 0) total.emptyAverageCutBps = Math.round(cut / total.emptyOffered);
  return total;
}

/**
 * The scheduled run (YR-1): every listing where something the rules read has changed since the
 * last one, and every listing whose day has turned. One listing's failure is recorded on that
 * listing and stops nobody else.
 */
export async function runDueYieldRules(deps: YieldDeps): Promise<YieldRun[]> {
  const { db, clock, log } = deps;
  const by: YieldActor = { sha256Hex: (s) => deps.crypto.sha256Hex(s), surface: "worker" };
  const due = await withoutTenant(db, (tx) => dueYieldProperties(tx, clock.now().toString()));
  const byOrg = new Map<string, string[]>();
  for (const d of due) byOrg.set(d.orgId, [...(byOrg.get(d.orgId) ?? []), d.propertyId]);
  const out: YieldRun[] = [];
  for (const [orgId, all] of byOrg) {
    const rules = await asSystem(db, orgId, (tx) => new DrizzleYieldRepository(tx, orgId).rules());
    for (let i = 0; i < all.length; i += BATCH) {
      const ids = all.slice(i, i + BATCH);
      const views = await asSystem(db, orgId, (tx) => loadYieldViews(tx, orgId, ids, clock, rules));
      for (const view of views)
        try {
          const r = await asSystem(db, orgId, (tx) => runYield(tx, orgId, view, rules, clock, by));
          if (r) out.push(r);
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          log.error({ orgId, propertyId: view.property.id, err: error }, "yield.failed");
          await asSystem(db, orgId, (tx) =>
            new DrizzleYieldRepository(tx, orgId).recordRun(view.property.id, {
              at: clock.now().toString(),
              seenDueAt: view.settings.dueAt,
              error,
            }),
          );
        }
    }
  }
  return out;
}
