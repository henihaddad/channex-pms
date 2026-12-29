import { asSystem, sawLink } from "@pms/db";
import { through } from "@/lib/link";
import { container } from "./container";
import { currentLink } from "./link";
import { myRights } from "./my-rights";
import { portfolioZone } from "./portfolio-day";
import { currentOrgId, currentPerson } from "./session";
import type { ActorCtx } from "./with-permission";

/** What the page on the phone shows to whoever opens it (spec 08 §8.7). */
export interface MyWork {
  /** Whose work the phone keeps while there is no signal. */
  me: string;
  /** The address of the page: `/cleaner`, or the one behind a link of their own. */
  page: string;
  byLink: boolean;
  /** The clock of the places: "today" is theirs, wherever the phone thinks it is. */
  zone: string;
  today: string;
  cleans: boolean;
  repairs: boolean;
}

/** Null when nothing on that page is for them. */
export async function myWork(): Promise<MyWork | null> {
  const [person, orgId, rights] = await Promise.all([currentPerson(), currentOrgId(), myRights()]);
  const cleans = rights.mayOwn("turnover:read_own");
  const repairs = rights.mayOwn("maintenance:read");
  if (!person || !orgId || (!cleans && !repairs)) return null;
  const c = await container();
  const zone = await asSystem(c.db.db, orgId, (tx) => portfolioZone({ tx, orgId }));
  return {
    ...{ me: person.userId, page: through(person.link?.key ?? null, "/cleaner") },
    ...{ byLink: person.link !== null, zone, today: c.clock.today(zone).toString() },
    ...{ cleans, repairs },
  };
}

/**
 * The open page asked for their work: the office sees when that was last (spec 08 §8.7a). A chat
 * that looks at an address to draw its preview runs no page, and a colleague's look is not theirs.
 */
export async function theyCame(ctx: ActorCtx): Promise<void> {
  const link = await currentLink();
  if (!link || link.visited) return;
  await sawLink(ctx.tx, link.userId, (await container()).clock.now().toString());
}
