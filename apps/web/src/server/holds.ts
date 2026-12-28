import {
  evaluate,
  evaluateOwnRows,
  type Decision,
  type Permission,
  type ScopeGraph,
  type ScopeRef,
} from "@pms/authz";
import type { Id, TenantState } from "@pms/core";
import { DrizzleIdentityRepository, heldGrants, rawRows, sql, type Tx } from "@pms/db";

/** Permissions that reveal guest PII or message bodies: never available to an impersonating operator (OPCON-1). */
const IMPERSONATION_BLOCKED: ReadonlySet<string> = new Set([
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
  "guest:erase",
]);
const isReadPermission = (p: string): boolean =>
  /:(read|read_own|read_financial|read_aggregate)$/.test(p);

/** Closed in a sample portfolio: what costs money, or opens it to the outside. */
const SAMPLE_BLOCKED: ReadonlySet<string> = new Set([
  "billing:manage",
  "api_key:create",
  "plugin:install",
  "webhook:manage",
  "org:transfer_ownership",
  "org:delete",
]);

/** An operator's approved session in a tenant (spec 02 §2.7), as far as rights go. */
export interface Impersonation {
  expiresAt: string;
  writeApproved: boolean;
}

/** Why an operator inside a tenant may not do this, or null when they may. */
export function closedToOperator(imp: Impersonation, permission: Permission): string | null {
  if (IMPERSONATION_BLOCKED.has(permission)) return "redacted during impersonation (OPCON-1)";
  if (!imp.writeApproved && !isReadPermission(permission))
    return "impersonation session is read-only";
  return null;
}

/** Whether a sample portfolio has no use for it (spec 12 §12.3b). */
export const closedInSample = (permission: Permission): boolean => SAMPLE_BLOCKED.has(permission);

export interface Whose {
  orgId: Id;
  /** A person, or the service account behind an API key. */
  subjectId: Id;
  kind: "user" | "service_account";
  impersonation: Impersonation | null;
  /** An ISO instant: grants end. */
  now: string;
}

/** What somebody holds in one organization. */
export interface Holds {
  /** Null for an organization that is not there (any more): nobody holds anything in it. */
  state: TenantState | null;
  sample: boolean;
  decide: (permission: Permission, target: ScopeRef) => Decision;
  /** For a handler that shows people their own rows only: theirs wherever the grant lies. */
  decideOwnRows: (permission: Permission) => Decision;
  /**
   * Whether they hold it in full, over the whole target. A right for own rows only (`⊙`) is not
   * that: "may read bookings" means everybody's.
   */
  can: (permission: Permission, target?: ScopeRef) => boolean;
}

async function scopeGraph(tx: Tx, orgId: Id): Promise<ScopeGraph> {
  const rows = await rawRows<{ group_id: string; property_id: string }>(
    tx,
    sql`select group_id, property_id from property_group_membership`,
  );
  const groupProperties = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!groupProperties.has(r.group_id)) groupProperties.set(r.group_id, new Set());
    groupProperties.get(r.group_id)!.add(r.property_id);
  }
  return { orgId, groupProperties };
}

/**
 * Everything that decides what somebody may do (spec 02 §2.1, §2.5), read inside the tenant's
 * transaction: once for each call of a handler (`withPermission`), once for each page that has to
 * know what to draw (`currentAccess`). Both decide with it, so neither can say something else.
 */
export async function holdsOf(tx: Tx, who: Whose): Promise<Holds> {
  const { orgId, subjectId, impersonation: imp, now } = who;
  const [org] = await rawRows<{ state: TenantState; sample: boolean }>(
    tx,
    sql`select state, coalesce((settings->>'sample')::boolean, false) as sample from organization where id = ${orgId}`,
  );
  const grants = imp
    ? [
        {
          id: "impersonation" as never,
          orgId,
          subjectType: "user" as const,
          subjectId,
          roleKey: "org_owner",
          customRoleId: null,
          scopeType: "organization" as const,
          scopeId: orgId,
          overrides: null,
          expiresAt: imp.expiresAt,
          createdBy: null,
        },
      ]
    : await new DrizzleIdentityRepository(tx).listGrantsForSubject(who.kind, subjectId);
  const held = { grants: heldGrants(grants), graph: await scopeGraph(tx, orgId), now };
  const everything = { kind: "organization" as const, id: orgId };
  const sample = org?.sample ?? false;
  return {
    state: org?.state ?? null,
    sample,
    decide: (permission, target) => evaluate({ ...held, permission, target }),
    decideOwnRows: (permission) => evaluateOwnRows({ ...held, permission }),
    can: (permission, target = everything) => {
      if (imp && closedToOperator(imp, permission)) return false;
      if (sample && closedInSample(permission)) return false;
      const d = evaluate({ ...held, permission, target });
      return d.allow && !d.rowFilter;
    },
  };
}
