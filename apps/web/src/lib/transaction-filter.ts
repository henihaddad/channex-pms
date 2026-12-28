import type { TransactionFilter } from "@pms/jobs";

const KINDS: readonly string[] = ["payment", "refund", "expense", "owner_payout"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The words in the address of the transactions page and of its CSV; what is not one is left out. */
export function transactionFilter(
  sp: Readonly<Record<string, string | undefined>>,
): Omit<TransactionFilter, "limit"> {
  const q = sp.q?.trim().slice(0, 100);
  return {
    ...(sp.kind && KINDS.includes(sp.kind) ? { kind: sp.kind as TransactionFilter["kind"] } : {}),
    ...(sp.property && UUID.test(sp.property) ? { propertyId: sp.property } : {}),
    ...(sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? { month: sp.month } : {}),
    ...(q ? { q } : {}),
  } as Omit<TransactionFilter, "limit">;
}
