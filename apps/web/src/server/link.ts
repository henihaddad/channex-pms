import { cookies, headers } from "next/headers";
import { linkLanguage, type Id, type LinkLanguage } from "@pms/core";
import { personOfLink, withoutTenant } from "@pms/db";
import { LINK_HEADER } from "@/lib/link";
import { container } from "./container";
import { COOKIES } from "./cookies";
import { notFound } from "./errors";

/** Whoever a request is from when it came through a link of somebody's own (spec 02 RBAC-13). */
export interface CurrentLink {
  key: string;
  userId: Id;
  /** The one organization it opens, and its name. */
  orgId: Id;
  orgName: string;
  name: string;
  locale: LinkLanguage;
  /** Somebody of the office looks at it: their look is not the person's own. */
  visited: boolean;
}

/** A request that came through a link, whether or not the link opens anything. */
export const cameByLink = async (): Promise<boolean> => (await headers()).has(LINK_HEADER);

/**
 * Asked once per request, in a handler too, where React's `cache` keeps nothing: the headers are
 * the same object throughout. What needs it inside a transaction finds it here and asks no second
 * connection.
 */
const asked = new WeakMap<object, Promise<CurrentLink | null>>();

/** Null for everybody else, and for a key that opens nothing (any more). */
export async function currentLink(): Promise<CurrentLink | null> {
  const h = await headers();
  const key = h.get(LINK_HEADER);
  if (key === null) return null;
  let link = asked.get(h);
  if (!link) asked.set(h, (link = opened(key)));
  return link;
}
/**
 * For what only a link opens. One that opens nothing is not there: whatever asked without a person
 * in front of it, such as a calendar, would take "sign in" for a password it has to ask for.
 */
export async function theLink(): Promise<CurrentLink> {
  const link = await currentLink();
  if (!link) throw notFound();
  return link;
}
/** After something on it has changed: the rest of this request reads it again. */
export const forgetLink = async (): Promise<void> => void asked.delete(await headers());

async function opened(key: string): Promise<CurrentLink | null> {
  if (!/^[A-Za-z0-9]{32}$/.test(key)) return null;
  const c = await container();
  const who = await withoutTenant(c.db.db, (tx) => personOfLink(tx, c.sha256Hex(key)));
  if (!who) return null;
  const jar = await cookies();
  const signedIn = jar.has(COOKIES.access) || jar.has(COOKIES.refresh);
  return {
    ...{ ...who, key, locale: linkLanguage(who.locale) },
    visited: signedIn && jar.get(COOKIES.org)?.value === who.orgId,
  };
}
