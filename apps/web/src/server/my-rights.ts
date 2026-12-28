import { cache } from "react";
import { SYSTEM_ROLE_TABLE, type Permission } from "@pms/authz";
import { asSystem, rightsHere } from "@pms/db";
import type { MyRights } from "@/lib/console-map";
import { closedToOperator, OPEN_WITHOUT_PLAN } from "./access-limits";
import { consoleContext } from "./console-context";
import { container } from "./container";
import { currentImpersonation } from "./operator";
import { currentOrgId, currentSession } from "./session";
import { rightOf } from "./with-permission";

const NOTHING: MyRights = { may: () => false, own: () => false };

/**
 * What whoever is signed in may do in this organization, once per request: which sections the menu
 * shows, which buttons a page has. It decides nothing (RBAC-2): `withPermission` asks again.
 */
export const myRights = cache(async (): Promise<MyRights> => {
  const [session, orgId] = await Promise.all([currentSession(), currentOrgId()]);
  if (!session || !orgId) return NOTHING;
  const [c, cx, operator] = await Promise.all([
    container(),
    consoleContext(orgId),
    currentImpersonation(),
  ]);
  const inTime = (p: Permission) => cx.access === "full" || OPEN_WITHOUT_PLAN.has(p);
  if (operator && operator.orgId === orgId) {
    const { allow } = SYSTEM_ROLE_TABLE.org_owner;
    const may = (p: Permission) =>
      allow.has(p) && closedToOperator(p, operator.writeApproved) === null && inTime(p);
    return { may, own: () => false };
  }
  const { all, own } = await asSystem(c.db.db, orgId, (tx) =>
    rightsHere(tx, orgId, session.userId, c.clock.now().toString()),
  );
  return { may: (p) => all.has(p) && inTime(p), own: (p) => own.has(p) && inTime(p) };
});

/** Which buttons a page has for them: each asks for the right that its own action asks for. */
export async function myButtons(): Promise<(action: unknown) => boolean> {
  const rights = await myRights();
  return (action) => {
    const right = rightOf(action);
    return !right || rights.may(right);
  };
}
