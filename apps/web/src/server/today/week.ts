import { LocalDate } from "@pms/core";
import type { ActorCtx } from "../with-permission";
import { currentUserName } from "../inbox";

/** How far ahead Today looks: the coming week. */
export const DAYS = 7;
export const plus = (iso: string, days: number): string =>
  LocalDate.parse(iso).plusDays(days).toString();

export interface Person {
  id: string;
  name: string;
}
export const whoAmI = async (ctx: ActorCtx): Promise<Person> => ({
  id: ctx.userId,
  name: await currentUserName(ctx),
});
