import {
  corrections,
  lastDay,
  lateExpenses,
  type StatementExpense,
  type StatementInput,
  type StatementNight,
} from "@pms/core";
import {
  asAdjustment,
  DrizzleOwnerCorrectionsRepository,
  type DrizzleOwnerRepository,
  type StatementRow,
  type Tx,
  type WrittenLine,
} from "@pms/db";

export interface StatementSources {
  input: StatementInput;
  ownerId: string;
  propertyId: string;
  previous: StatementRow | null;
  /** Lines written by hand that the draft stands on. */
  written: WrittenLine[];
}

/**
 * Everything one statement is worked out from (spec 17 §17.2), from the recorded terms and the ledgers
 * and never from a number typed into a statement (AGR-3): the nights and the approved expenses of the
 * period, owner stays, and what came in too late for the statements before it. Pure data out; the
 * caller runs `computeStatement`.
 */
export async function statementInput(
  deps: { tx: Tx; orgId: string; repo: DrizzleOwnerRepository },
  agreementKey: string,
  period: { from: string; to: string },
  draftId: string | null,
): Promise<StatementSources | null> {
  const { repo } = deps;
  const late = new DrizzleOwnerCorrectionsRepository(deps.tx, deps.orgId);
  const segments = await repo.segmentsFor(agreementKey, period);
  const latest = segments.at(-1);
  if (!latest) return null;
  const date = lastDay(period.to);
  // one after the other: they share one connection
  const nights: StatementNight[] = [];
  const expenses: StatementExpense[] = [];
  for (const s of segments) {
    nights.push(...(await repo.nightsFor(s, period)));
    expenses.push(...(await repo.approvedExpensesFor(s, period, draftId)));
  }
  // a night belongs to one segment, the terms in force on its date
  const once = new Map(nights.map((n) => [`${n.roomKey}:${n.date}`, n]));
  const earlier = await repo.statements({ agreementKey, before: period.from });
  const versions = await repo.versions(agreementKey);
  const written = await late.written(agreementKey, draftId);
  return {
    input: {
      period,
      currency: latest.currency,
      segments,
      nights: [...once.values()],
      expenses: [...new Map(expenses.map((e) => [e.id, e])).values()],
      lateExpenses: lateExpenses(
        await late.lateExpenses(agreementKey, { ...latest, before: period.from }, draftId),
        versions,
      ),
      ownerStays: await repo.ownerStayNightsFor(latest, period),
      adjustments: [...(await sinceSent()), ...written.map((w) => asAdjustment(w, date))],
      // what was said to be carried forward and that no statement has taken up since
      openingBalanceMinor: earlier.reduce(
        (a, s) => a + Number(s.totals.carriedForward ?? 0) - Number(s.totals.openingBalance ?? 0),
        0,
      ),
      holdBackReleasedMinor: Number(earlier[0]?.totals.holdBackRetained ?? 0),
      ownerStayNightsUsedBefore: await repo.ownerStayNightsUsedBefore(
        latest.ownerId,
        latest.propertyId,
        period.from,
      ),
    },
    ownerId: latest.ownerId,
    propertyId: latest.propertyId,
    previous: earlier[0] ?? null,
    written,
  };

  /** STMT-4: what the reservations say differently by now about nights an owner has had a statement for. */
  async function sinceSent() {
    const statements = await late.sent(agreementKey);
    if (statements.length === 0) return [];
    const window = {
      from: statements.reduce((a, s) => (s.period.from < a ? s.period.from : a), date),
      to: statements.reduce((a, s) => (s.period.to > a ? s.period.to : a), ""),
    };
    const used = new Set(statements.flatMap((s) => s.segments.map((g) => g.version)));
    const now = new Map<number, StatementNight[]>();
    for (const v of versions)
      if (used.has(v.version)) now.set(v.version, await repo.nightsFor(v, window));
    return corrections({
      statements,
      versions,
      nightsNow: (version) => now.get(version) ?? [],
      corrected: await late.corrected(agreementKey, draftId),
      date,
      currency: latest!.currency,
    });
  }
}
