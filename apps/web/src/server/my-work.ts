import { asSystem } from "@pms/db";
import { container } from "./container";
import { myRights } from "./my-rights";
import { portfolioZone } from "./portfolio-day";
import { currentOrgId, currentSession } from "./session";

/** What the page on the phone shows to whoever opens it (spec 08 §8.7). */
export interface MyWork {
  /** Whose work the phone keeps while there is no signal. */
  me: string;
  /** The clock of the places: "today" is theirs, wherever the phone thinks it is. */
  zone: string;
  today: string;
  cleans: boolean;
  repairs: boolean;
}

/** Null when nothing on that page is for them. */
export async function myWork(): Promise<MyWork | null> {
  const [session, orgId, rights] = await Promise.all([
    currentSession(),
    currentOrgId(),
    myRights(),
  ]);
  const cleans = rights.mayOwn("turnover:read_own");
  const repairs = rights.mayOwn("maintenance:read");
  if (!session || !orgId || (!cleans && !repairs)) return null;
  const c = await container();
  const zone = await asSystem(c.db.db, orgId, (tx) => portfolioZone({ tx, orgId }));
  return { me: session.userId, zone, today: c.clock.today(zone).toString(), cleans, repairs };
}
