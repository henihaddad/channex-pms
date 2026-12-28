"use server";

import { revalidatePath } from "next/cache";
import { timeOfDay } from "@pms/core";
import { DrizzleBookingEngineRepository } from "@pms/db";
import { addGuestExtra, guestCancel, guestMessage } from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { withGuestSession } from "@/server/guest-session";
import { HttpProblem } from "@/server/errors";
import { outside } from "@/server/outside";

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();

/** Pre-check-in (spec 10 §10.6): arrival time, guests, preferences; feeds the front-desk board. */
export const savePreCheckinAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const c = await engineDeps();
  const guests = str(fd, "guests")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [name = "", ...rest] = l.split(" ");
      return { name, surname: rest.join(" ") };
    });
  const time = str(fd, "arrivalTime");
  const arrivalTime = timeOfDay(time);
  await new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto).savePreCheckin(
    ctx.bookingId,
    {
      arrivalTime,
      idDocumentRef: null,
      // an old browser lets them write "after midnight": no time, and still something they said
      preferences:
        [arrivalTime ? "" : time, str(fd, "preferences")].filter(Boolean).join("\n") || null,
      guests,
    },
  );
  revalidatePath("/guest");
});

/** A portal message is an inbound message on the direct thread; the inbox answers it like any other. */
export const sendGuestMessageAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const body = str(fd, "body");
  if (!body) throw new HttpProblem(400, "empty_message", "Write something first");
  await guestMessage(await engineDeps(), ctx.tx, ctx.orgId, ctx.bookingId, body);
  revalidatePath("/guest");
});

/** Extras after booking go straight on the bill, at the checkout's price (spec 10 §10.5). */
export const addExtraAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  await addGuestExtra(await engineDeps(), ctx.tx, ctx.orgId, {
    bookingId: ctx.bookingId,
    extraId: str(fd, "extraId"),
  });
  revalidatePath("/guest", "layout");
});

/**
 * Self-service cancellation where the policy allows it, fee shown first (spec 10 §10.6). What they
 * paid too much goes back to their card, which nobody waits for inside a transaction.
 */
export const cancelBookingAction = withGuestSession<[], void>((ctx) =>
  outside(async (run) => {
    await guestCancel(await engineDeps(), ctx.orgId, ctx.bookingId, run);
    revalidatePath("/guest", "layout");
  }),
);
