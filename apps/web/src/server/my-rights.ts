import { cache } from "react";
import { evaluate, type Grant, type Permission } from "@pms/authz";
import { consoleAccess, onTheLink, stateHere, type Id, type TenantState } from "@pms/core";
import {
  DrizzleIdentityRepository,
  evaluated,
  overTheWhole,
  rawRows,
  sql,
  withoutTenant,
} from "@pms/db";
import { closedToOperator, openWhenSuspended } from "./closed";
import { container } from "./container";
import { currentImpersonation } from "./operator";
import { currentOrgId, currentPerson } from "./session";

/** Once per request (React `cache`): the menu, the account line and the page ask the same thing. */
const membership = cache(async (userId: Id, orgId: Id) => {
  const c = await container();
  return withoutTenant(c.db.db, async (tx) => {
    const grants = await new DrizzleIdentityRepository(tx).listGrantsForSubject("user", userId);
    const [org] = await rawRows<{ state: TenantState }>(
      tx,
      sql`select state from organization where id = ${orgId}`,
    );
    return { grants: grants.filter((g) => g.orgId === orgId), state: org?.state ?? null };
  });
});

/** A person's grants in one organization. */
export const grantsIn = async (userId: Id, orgId: Id) => (await membership(userId, orgId)).grants;

/**
 * What the signed-in person can open: for the menu, for the page they land on and for the words
 * around both. Leaving out what they cannot open is a courtesy (RBAC-2), never the control: every
 * page and every button asks again.
 */
export interface MyRights {
  /** For the whole organization: what a console page needs. */
  may(permission: Permission): boolean;
  /** For their own rows at least: what "My day" and the owner portal need. */
  mayOwn(permission: Permission): boolean;
}
const NOTHING: MyRights = { may: () => false, mayOwn: () => false };

/** In one of their organizations, which need not be the one this browser is in. */
export const rightsIn = cache(async (orgId: Id | null): Promise<MyRights> => {
  const person = await currentPerson();
  if (!person || !orgId) return NOTHING;
  const [{ grants, state }, imp, c] = await Promise.all([
    membership(person.userId, orgId),
    currentImpersonation(),
    container(),
  ]);
  const closed = state !== null && consoleAccess(stateHere(state, c.hosted)) === "billing_only";
  const open = (permission: Permission): boolean => !closed || openWhenSuspended(permission);
  if (imp) {
    if (imp.orgId !== orgId) return NOTHING;
    const may = (p: Permission) => open(p) && closedToOperator(p, imp.writeApproved) === null;
    return { may, mayOwn: may };
  }
  // through a link of somebody's own there is little to open, whatever else they may be (RBAC-13)
  const mine = evaluated(person.link ? onTheLink(grants, person.link.orgId) : grants);
  const now = c.clock.now().toString();
  const whole = overTheWhole(mine, orgId, now);
  const graph = { orgId, groupProperties: new Map<string, Set<string>>() };
  const somewhere = (permission: Permission) => (grant: Grant) =>
    evaluate({ grants: [grant], permission, target: grant.scope, graph, now }).allow;
  return {
    may: (p) => open(p) && whole(p),
    mayOwn: (p) => open(p) && mine.some(somewhere(p)),
  };
});
export const myRights = async (): Promise<MyRights> => rightsIn(await currentOrgId());
