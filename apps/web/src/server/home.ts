import { myRights, type MyRights } from "./my-rights";

export type Home = "/" | "/owner" | "/cleaner" | "/settings/billing" | "/settings";

/**
 * The page somebody's work is on, where signing in takes them (spec 02 §2.2): the console opens on
 * Today, an owner on their places, and whoever cleans or repairs on their own day on the phone.
 */
export function homeOf({ may, mayOwn }: MyRights): Home {
  if (may("report:read")) return "/";
  if (mayOwn("statement:read_own")) return "/owner";
  if (mayOwn("turnover:read_own") || mayOwn("maintenance:read")) return "/cleaner";
  // a suspended account reaches the page where it is put right, by whoever can put it right
  if (may("billing:read")) return "/settings/billing";
  return "/settings";
}
export const myHome = async (): Promise<Home> => homeOf(await myRights());
