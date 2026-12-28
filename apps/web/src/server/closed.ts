/** What stays closed whatever the role says: the wrapper refuses it, the menu does not offer it. */

/** Permissions that reveal guest PII or message bodies: never available to an impersonating operator (OPCON-1). */
const CLOSED: ReadonlySet<string> = new Set([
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
const isRead = (permission: string): boolean =>
  /:(read|read_own|read_financial|read_aggregate)$/.test(permission);

/** Why an operator inside a tenant (spec 02 §2.7) may not do this, or null when they may. */
export function closedToOperator(permission: string, writeApproved: boolean): string | null {
  if (CLOSED.has(permission)) return "redacted during impersonation (OPCON-1)";
  if (!writeApproved && !isRead(permission)) return "impersonation session is read-only";
  return null;
}

/** What a suspended or expired tenant can still do: reach billing, read the org, sign out (spec 12 §12.3). */
const OPEN_WHEN_SUSPENDED: ReadonlySet<string> = new Set([
  "billing:read",
  "billing:manage",
  "org:read",
  "member:read",
  "export:execute",
]);
export const openWhenSuspended = (permission: string): boolean =>
  OPEN_WHEN_SUSPENDED.has(permission);
