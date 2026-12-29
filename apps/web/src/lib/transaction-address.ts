import {
  isReportPeriod,
  periodRange,
  type DateRange,
  type LocalDate,
  type ReportPeriod,
} from "@pms/core";
import { TRANSACTION_KINDS, type TransactionFilter, type TransactionKind } from "@pms/db";
import { address, chosenDays, daysOf, propertyOf, type Said } from "./report-address";

/** How many transactions the page shows, and the most it goes up to: the files hold them all. */
export const TRANSACTIONS_SHOWN = 50;
const MOST = 1000;

/** The stretches the page offers besides "any time": what books are closed by. */
export const TRANSACTION_PERIODS = [
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
] as const satisfies readonly ReportPeriod[];

/** What the address of the page Transactions says, the same for the page and for its files. */
export interface TransactionAddress {
  kind: TransactionKind | null;
  /** How it was paid: "cash", "card"… */
  how: string | null;
  /** A stretch by its name; null for two days somebody chose, and for any time. */
  preset: ReportPeriod | null;
  /** Null for any time. */
  period: DateRange | null;
  propertyId: string | null;
  /** What somebody looks for; empty when nothing. */
  q: string;
  limit: number;
}

/** Of an expense nobody writes down how it was paid: with both words the list would be empty. */
export const paidSomehow = (kind: TransactionKind | null): boolean => kind !== "expense";

/** An address is typed and kept: what it does not say, or says wrong, is what the page starts with. */
export function transactionAddress(said: Said, today: LocalDate): TransactionAddress {
  const kind = TRANSACTION_KINDS.find((k) => k === said.kind) ?? null;
  const how = said.how ?? "";
  const preset = isReportPeriod(said.period) ? said.period : null;
  return {
    kind,
    how: paidSomehow(kind) && /^[a-z_]{1,40}$/.test(how) ? how : null,
    preset,
    period: preset ? periodRange(preset, today) : chosenDays(said.from, said.to),
    propertyId: propertyOf(said),
    q: (said.q ?? "").trim().slice(0, 100),
    limit: Math.min(Math.max(Math.trunc(Number(said.limit)) || 0, TRANSACTIONS_SHOWN), MOST),
  };
}

/** What of the address narrows the list. */
export const transactionFilter = (a: TransactionAddress): TransactionFilter => ({
  ...(a.kind ? { kind: a.kind } : {}),
  ...(a.how ? { method: a.how } : {}),
  ...(a.propertyId ? { propertyIds: [a.propertyId] } : {}),
  ...(a.period ? { from: a.period.start.toString(), to: a.period.end.toString() } : {}),
  ...(a.q ? { q: a.q } : {}),
});

export const isNarrowed = (a: TransactionAddress): boolean =>
  Object.keys(transactionFilter(a)).length > 0;

type Words = Record<string, string | null | undefined>;

/** The words of the address, with what is not worth saying left out. */
export const transactionWords = (a: Omit<TransactionAddress, "limit">): Words => ({
  kind: a.kind,
  how: paidSomehow(a.kind) ? a.how : null,
  ...(a.preset ? { period: a.preset } : a.period ? daysOf(a.period) : {}),
  property: a.propertyId,
  q: a.q,
});

/** The same list with something changed, from its beginning again. */
export function transactionsHref(
  a: TransactionAddress,
  over: Partial<TransactionAddress> = {},
): string {
  const limit = over.limit ?? TRANSACTIONS_SHOWN;
  return address("/financials/transactions", {
    ...transactionWords({ ...a, ...over }),
    limit: limit > TRANSACTIONS_SHOWN ? String(Math.min(limit, MOST)) : null,
  });
}

export const canShowMore = (a: TransactionAddress, shown: number, total: number): boolean =>
  shown < total && a.limit < MOST;

/** The same rows as a file: with its days written out, because "last month" moves. */
export const transactionsFileHref = (a: TransactionAddress, format: "xlsx" | "csv"): string =>
  address("/api/v1/transactions/export", { ...transactionWords({ ...a, preset: null }), format });
