import { cache } from "react";
import { DrizzleOperatorRepository, portfolioDayOf, rawRows, sql, withoutTenant } from "@pms/db";
import { consoleAccess, purgedAfter, stateHere, type Closing, type TenantState } from "@pms/core";
import { container } from "./container";
import { currentImpersonation, currentOperator } from "./operator";

export interface ConsoleContext {
  state: TenantState;
  access: "full" | "billing_only";
  /** The day everything is deleted, once somebody closed the account (spec 12 §12.3). */
  deletedOn: string | null;
  announcements: Array<{ id: string; title: string; body: string; level: string }>;
  impersonation: { orgName: string; expiresAt: string } | null;
  isOperator: boolean;
  /**
   * What the header's upgrade pill needs: the plan and, during the trial, the days left.
   * Null when self-hosted: there are no plans, so nothing is tried out (`stateHere`).
   */
  plan: { key: string; name: string; trialDaysLeft: number | null } | null;
}

/**
 * Everything the console shell shows above the page: state banners, announcements, the plan. Every
 * page pays for it, so nothing belongs here that only one page shows. The reads are independent
 * and run side by side; `cache` makes the layout and the page share one load per request.
 */
export const consoleContext = cache(async (orgId: string): Promise<ConsoleContext> => {
  const c = await container();
  // a trial ends for every customer at the same moment: on the day of the sweep that ends it
  // eslint-disable-next-line no-restricted-syntax
  const today = c.clock.today("UTC").toString();
  const orgRead = withoutTenant(c.db.db, async (tx) => {
    // one transaction for the global reads: the org's state, its announcements, its plan
    const [row] = await rawRows<{ state: TenantState; closing: Closing | null }>(
      tx,
      sql`select state, settings -> 'closing' as closing from organization where id = ${orgId}`,
    );
    const announcements = await new DrizzleOperatorRepository(tx).activeAnnouncementsFor(orgId);
    // the trial ends on the subscription's date, or the starter plan's trial length after sign-up
    // (the same rule as the expireTrials sweep in @pms/jobs)
    const [sub] = await rawRows<{
      key: string | null;
      name: string | null;
      days_left: number | null;
    }>(
      tx,
      // eslint-disable-next-line no-restricted-syntax
      sql`select p.key, p.name,
            (coalesce(s.trial_ends_on, (o.created_at::date + (select trial_days from plan where key = 'starter')))
              - ${today}::date)::int as days_left
          from organization o left join subscription s on s.org_id = o.id left join plan p on p.id = s.plan_id
          where o.id = ${orgId}`,
    );
    const state = stateHere(row?.state ?? "trial", c.hosted);
    const deletedOn = row?.closing
      ? await portfolioDayOf(tx, orgId, purgedAfter(row.closing))
      : null;
    return { state, deletedOn, announcements, sub };
  });
  const [{ state, deletedOn, announcements, sub }, imp, operator] = await Promise.all([
    orgRead,
    currentImpersonation(),
    currentOperator(),
  ]);
  return {
    plan:
      state === "trial"
        ? {
            key: sub?.key ?? "trial",
            name: sub?.name ?? "Trial",
            trialDaysLeft: Math.max(0, sub?.days_left ?? 0),
          }
        : sub?.key
          ? { key: sub.key, name: sub.name ?? sub.key, trialDaysLeft: null }
          : null,
    state,
    access: consoleAccess(state),
    deletedOn,
    announcements,
    impersonation: imp ? { orgName: imp.orgName, expiresAt: imp.expiresAt } : null,
    isOperator: operator !== null,
  };
});
