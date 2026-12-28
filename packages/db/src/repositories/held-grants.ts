import {
  evaluate,
  SYSTEM_ROLE_TABLE,
  type Grant,
  type Permission,
  type RoleDefinition,
  type RoleKey,
} from "@pms/authz";
import type { GrantRecord } from "@pms/core";

/** A role we have no definition of allows nothing; what the grant itself adds or takes still counts. */
const NOTHING: RoleDefinition = {
  key: "custom",
  allow: new Set(),
  stepUp: new Set(),
  rowFilter: new Map(),
  grantable: new Set(),
  maxScope: new Map(),
};
const isRole = (key: string | null): key is RoleKey =>
  key !== null && Object.hasOwn(SYSTEM_ROLE_TABLE, key);

/** Stored grants the way the evaluator reads them (spec 02 §2.5): one place, for every caller. */
export const heldGrants = (records: readonly GrantRecord[]): Grant[] =>
  records.map((g) => ({
    role: isRole(g.roleKey) ? g.roleKey : { custom: NOTHING },
    scope: { kind: g.scopeType, id: g.scopeId },
    ...(g.overrides
      ? {
          overrides: {
            ...(g.overrides.allow ? { allow: g.overrides.allow as Permission[] } : {}),
            ...(g.overrides.deny ? { deny: g.overrides.deny as Permission[] } : {}),
          },
        }
      : {}),
    expiresAt: g.expiresAt,
  }));

/**
 * Whether these grants allow something in the whole organization: not only in one of its listings,
 * and not only for the person's own rows.
 */
export const mayEverywhere = (
  records: readonly GrantRecord[],
  orgId: string,
  permission: Permission,
  now: string,
): boolean => {
  const d = evaluate({
    grants: heldGrants(records),
    permission,
    target: { kind: "organization", id: orgId },
    // a group never covers the organization, so nobody has to look up what is in it
    graph: { orgId, groupProperties: new Map() },
    now,
  });
  return d.allow && !d.rowFilter;
};
