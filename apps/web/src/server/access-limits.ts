import type { Permission } from "@pms/authz";

/** What narrows a right that somebody's role gives them: whose session it is, and an unpaid bill. */

/** Permissions that reveal guest PII or message bodies: never available to an impersonating operator (OPCON-1). */
const IMPERSONATION_BLOCKED: ReadonlySet<Permission> = new Set<Permission>([
  "booking:read_pii",
  "booking:read_payment_instrument",
  "message:read",
  "message:send",
  "access_credential:read",
  "channel:read_credentials",
  "api_key:create",
  "impersonation:execute",
  "org:transfer_ownership",
  "org:delete",
]);
const reads = (p: Permission): boolean => /:(read|read_own|read_financial|read_aggregate)$/.test(p);

/** Why an operator inside a tenant may not do something; null when they may (spec 02 §2.7). */
export function closedToOperator(p: Permission, writeApproved: boolean): string | null {
  if (IMPERSONATION_BLOCKED.has(p)) return "redacted during impersonation (OPCON-1)";
  return writeApproved || reads(p) ? null : "impersonation session is read-only";
}

/** What a suspended or expired tenant can still do: reach billing, read the org, sign out (spec 12 §12.3). */
export const OPEN_WITHOUT_PLAN: ReadonlySet<Permission> = new Set<Permission>([
  "billing:read",
  "billing:manage",
  "org:read",
  "member:read",
  "export:execute",
]);
