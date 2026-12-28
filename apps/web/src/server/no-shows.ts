import type { StayEnding } from "@pms/core";
import type { FolioView, ReservationDetail } from "@pms/db";
import { noShowToday, wayBackOf, type WayBack } from "@pms/jobs";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/** What the front desk can say about a guest who has not come (spec 08 §8.10), by room. */
export interface Absences {
  /** Their day has come: what a no-show comes to, null where the channel collects the price. */
  waited: Map<string, StayEnding | null>;
  /** Given up on: what it takes to expect them after all. */
  givenUp: Map<string, WayBack>;
}

/** What the guest is charged on their bill for not coming, whatever has been corrected since. */
export const noShowFee = (folios: ReadonlyArray<Pick<FolioView, "lines">>): number =>
  folios
    .flatMap((f) => f.lines)
    .reduce((sum, l) => (l.kind === "no_show_fee" ? sum + l.amountMinor : sum), 0);

/**
 * Everything the two dialogs name before somebody confirms them, as it stands today. Nothing for
 * somebody who may not check anybody in: they read that nobody came, and leave it at that.
 */
export async function absencesOf(
  ctx: ActorCtx,
  d: ReservationDetail,
  today: string,
): Promise<Absences> {
  const waited: Absences["waited"] = new Map();
  const givenUp: Absences["givenUp"] = new Map();
  const decides = ctx.can("booking:check_in_out", { kind: "property", id: d.propertyId });
  if (!decides || d.status === "cancelled" || d.arrivalDate > today) return { waited, givenUp };
  const c = await container();
  for (const { id: bookingRoomId, stayState } of d.rooms) {
    const which = { bookingId: d.id, bookingRoomId };
    if (stayState === "expected")
      waited.set(bookingRoomId, await noShowToday(c, ctx.tx, ctx.orgId, which));
    if (stayState === "no_show")
      givenUp.set(bookingRoomId, await wayBackOf(c, ctx.tx, ctx.orgId, which));
  }
  return { waited, givenUp };
}
