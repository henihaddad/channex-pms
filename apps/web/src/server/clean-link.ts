import { cache } from "react";
import { cookies } from "next/headers";
import { asSystem, DrizzleCleaningRepository, type CleanerRow, type Tx } from "@pms/db";
import { cleanerAt, cleanerPage, type CleanerPage, type CleaningDeps } from "@pms/jobs";
import { container } from "./container";
import { COOKIES } from "./session";

export interface AtWork {
  deps: CleaningDeps;
  tx: Tx;
  orgId: string;
  cleaner: CleanerRow;
}

/**
 * Does something as the person behind a cleaner's address (spec 08 §8.7a). Nobody signs in: the
 * address is the way in, and it opens the jobs of one person. Null when it opens nothing.
 */
export async function asCleaner<T>(
  token: string,
  run: (at: AtWork) => Promise<T>,
): Promise<T | null> {
  const { clock, crypto, db } = await container();
  const link = await cleanerAt({ db: db.db, crypto }, token);
  if (!link) return null;
  return asSystem(db.db, link.orgId, async (tx) => {
    const cleaner = await new DrizzleCleaningRepository(tx, link.orgId, crypto).get(link.id);
    return cleaner ? run({ deps: { clock, crypto }, tx, orgId: link.orgId, cleaner }) : null;
  });
}

/** What stands on the page behind an address; read once for the title and the page. */
export const cleanPageAt = cache((token: string): Promise<CleanerPage | null> =>
  asCleaner(token, ({ deps, tx, orgId, cleaner }) => cleanerPage(deps, tx, orgId, cleaner.id)),
);

/** The browser of somebody from the team, who looks at the page of somebody else. */
export async function fromTheTeam(): Promise<boolean> {
  const jar = await cookies();
  return jar.has(COOKIES.access) || jar.has(COOKIES.refresh);
}
