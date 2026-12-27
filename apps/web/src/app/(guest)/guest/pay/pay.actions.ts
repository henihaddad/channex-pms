"use server";

import { revalidatePath } from "next/cache";
import { forgetKeptCard } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { takePayment, type PayState } from "@/server/guest-pay";
import { withGuestSession } from "@/server/guest-session";
import { outside } from "@/server/outside";

/** Pay what is due, all of it or the deposit; the amount is worked out here (spec 10 §10.4d). */
export const payAction = withGuestSession<[PayState, FormData], PayState>(async (ctx, _prev, fd) =>
  outside(async (run) => {
    const state = await takePayment(ctx, fd, run);
    revalidatePath("/guest", "layout");
    return state;
  }),
);

/** The guest takes back their yes to a kept card. */
export const forgetCardAction = withGuestSession<[], void>(async (ctx) => {
  await forgetKeptCard(await engineDeps(), ctx.tx, ctx.orgId, {
    bookingId: ctx.bookingId,
    by: { type: "guest", id: ctx.bookingId },
  });
  revalidatePath("/guest", "layout");
});
