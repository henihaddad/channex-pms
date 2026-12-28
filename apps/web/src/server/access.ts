import { cache } from "react";
import type { Permission } from "@pms/authz";
import { withTenant } from "@pms/db";
import { container } from "./container";
import { holdsOf } from "./holds";
import { currentImpersonation } from "./operator";
import { currentOrgId, currentSession } from "./session";

/**
 * What the signed-in person may do where they are, for whatever a page draws around its content:
 * the menu, a button, the page they start on. It decides nothing (spec 02 RBAC-2): every handler
 * asks again, with the same reading of the same grants.
 */
export interface Access {
  /** In full, for the whole organization. */
  can: (permission: Permission) => boolean;
  /** At least for their own rows: the tasks given to them, the listings they own. */
  own: (permission: Permission) => boolean;
}

/** Null when nobody is signed in, or no organization is chosen. */
async function readAccess(): Promise<Access | null> {
  const [session, orgId] = await Promise.all([currentSession(), currentOrgId()]);
  if (!session || !orgId) return null;
  const [c, impersonation] = await Promise.all([container(), currentImpersonation()]);
  // the session is for one tenant: in any other the operator is nobody
  if (impersonation && impersonation.orgId !== orgId) return null;
  const holds = await withTenant(
    c.db.db,
    { orgId, actor: { type: "user", id: session.userId } },
    (tx) =>
      holdsOf(tx, {
        orgId,
        subjectId: session.userId,
        kind: "user",
        impersonation,
        now: c.clock.now().toString(),
      }),
  );
  return {
    can: (permission) => holds.can(permission),
    own: (permission) => holds.can(permission) || holds.decideOwnRows(permission).allow,
  };
}

/** Once per request: the layout and the page share it (React `cache`). */
export const currentAccess = cache(readAccess);
