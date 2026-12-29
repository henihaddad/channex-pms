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
  // it cannot be taken back, and what is known of a guest is the host's to erase
  "guest:erase",
  // what the people of a tenant are told is theirs, and no device of an operator hears it
  "notification:manage_own",
]);
const isRead = (permission: string): boolean =>
  /:(read|read_own|read_financial|read_aggregate)$/.test(permission);

/** Why an operator inside a tenant (spec 02 §2.7) may not do this, or null when they may. */
export function closedToOperator(permission: string, writeApproved: boolean): string | null {
  if (CLOSED.has(permission)) return "redacted during impersonation (OPCON-1)";
  if (!writeApproved && !isRead(permission)) return "impersonation session is read-only";
  return null;
}

/**
 * What a suspended, expired or closing tenant can still do (spec 12 §12.3): reach billing, read the
 * org, take the data along, sign out. Somebody whose trial is over can still close the account, and
 * whoever closed it can keep it.
 */
const OPEN_WHEN_SUSPENDED: ReadonlySet<string> = new Set([
  "billing:read",
  "billing:manage",
  "org:delete",
  "org:read",
  "member:read",
  "export:execute",
  // people are still told of guests who arrive, so they can still say how
  "notification:manage_own",
]);
export const openWhenSuspended = (permission: string): boolean =>
  OPEN_WHEN_SUSPENDED.has(permission);
