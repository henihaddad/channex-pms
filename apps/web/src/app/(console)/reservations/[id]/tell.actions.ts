"use server";

import { revalidatePath } from "next/cache";
import type { BookingReport } from "@pms/core";
import { channelTeller, feeWaived } from "@/server/channel-reports";
import { assertInProperty } from "@/server/moves";
import { outside, type Outside } from "@/server/outside";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import type { StayAnswer } from "../reservations.actions";

/**
 * What Booking.com is told about a stay it sold (spec 05 BK-13; persona: front office). None of it
 * moves money here, so none asks for a password; the dialog says what cannot be taken back.
 */
const onStay = {
  stepUp: false,
  scope: "property" as const,
  resolveScope: (_p: StayAnswer, fd: FormData) => ({
    kind: "property" as const,
    id: String(fd.get("propertyId")),
  }),
  subject: (_p: StayAnswer, fd: FormData) => ({
    kind: "booking",
    id: String(fd.get("bookingId")),
  }),
};

/** Writes it down, says it after the commit, and answers with what the channel said. */
async function tell(
  ctx: ActorCtx,
  fd: FormData,
  reportOf: (bookingId: string) => BookingReport | Promise<BookingReport>,
): Promise<StayAnswer | Outside<StayAnswer>> {
  const bookingId = String(fd.get("bookingId"));
  await assertInProperty(ctx, bookingId, String(fd.get("propertyId")));
  const teller = await channelTeller(ctx, bookingId, await reportOf(bookingId));
  if ("error" in teller) return { error: teller.error };
  return outside(async (run) => {
    const said = await teller.tell(run);
    revalidatePath(`/reservations/${bookingId}`);
    return { ok: true, said };
  });
}

/** Nobody came, and the channel does not know yet. */
export const tellNoShowAction = withPermission<[StayAnswer, FormData], StayAnswer>(
  "booking:check_in_out",
  { ...onStay, auditInput: (_p, fd) => ({ told: "no_show", waived: fd.get("waive") === "on" }) },
  async (ctx, _prev, fd) =>
    tell(ctx, fd, async (bookingId) => ({
      kind: "no_show",
      waivedFees: await feeWaived(ctx, bookingId, fd.get("waive") === "on"),
    })),
);

/** The card does not work: the channel asks the guest for another one. */
export const reportCardAction = withPermission<[StayAnswer, FormData], StayAnswer>(
  "payment:capture",
  { ...onStay, auditInput: () => ({ told: "invalid_card" }) },
  async (ctx, _prev, fd) => tell(ctx, fd, () => ({ kind: "invalid_card" })),
);

/** No card that works came: the channel ends the reservation. */
export const endForCardAction = withPermission<[StayAnswer, FormData], StayAnswer>(
  "booking:cancel",
  { ...onStay, auditInput: () => ({ told: "cancel_invalid_card" }) },
  async (ctx, _prev, fd) => tell(ctx, fd, () => ({ kind: "cancel_invalid_card" })),
);
