"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { timeOfDay } from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzleDepositRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
} from "@pms/db";
import {
  addExtra,
  depositLink,
  EngineError,
  guestCancel,
  guestMessage,
  paymentLink,
} from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { withGuestSession } from "@/server/guest-session";
import { HttpProblem } from "@/server/errors";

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
  // an old browser lets them write "after midnight": that is no hour, and still something they said
  const typed = str(fd, "arrivalTime");
  const arrivalTime = timeOfDay(typed);
  const said = [arrivalTime ? "" : typed, str(fd, "preferences")].filter(Boolean).join("\n");
  await new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto).savePreCheckin(
    ctx.bookingId,
    {
      ...(fd.has("arrivalTime") ? { arrivalTime } : {}),
      idDocumentRef: null,
      preferences: said || null,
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

/**
 * Extras after booking (spec 10 §10.5): priced for the party and the nights, on the bill and in
 * what is still to be paid. The place is the booking's own, whatever the form says.
 */
export const addExtraAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const c = await engineDeps();
  const stay = await new DrizzleTermsRepository(ctx.tx, ctx.orgId).stay(ctx.bookingId);
  if (!stay || stay.status === "cancelled")
    throw new HttpProblem(409, "booking_cancelled", "This booking is cancelled");
  const extra = (
    await new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto).extras(stay.propertyId)
  ).find((e) => e.id === str(fd, "extraId") && e.active);
  if (!extra) throw new HttpProblem(404, "not_found", "Extra not found");
  await addExtra(c, ctx.tx, ctx.orgId, ctx.bookingId, extra, `guest:${str(fd, "key")}`);
  revalidatePath("/guest");
});

/** Open the payment page of one amount this stay still owes (PAY-7). */
export const payNowAction = withGuestSession.outside<[FormData], void>(async (ctx, fd) => {
  const deps = await engineDeps();
  const url = await ctx.run(async (tx) => {
    const p = await new DrizzlePaymentScheduleRepository(tx, ctx.orgId).get(str(fd, "id"));
    return p?.bookingId === ctx.bookingId && p.state === "scheduled"
      ? paymentLink(deps, tx, ctx.orgId, p.id)
      : null;
  });
  if (url) redirect(url);
  revalidatePath("/guest");
});

/** Open the page where this stay's damage deposit is left (spec 08 §8.9b). */
export const leaveDepositAction = withGuestSession.outside<[FormData], void>(async (ctx, fd) => {
  const deps = await engineDeps();
  const url = await ctx.run(async (tx) => {
    const d = await new DrizzleDepositRepository(tx, ctx.orgId).get(str(fd, "id"));
    return d?.bookingId === ctx.bookingId && d.state === "asked"
      ? depositLink(deps, tx, ctx.orgId, d.id)
      : null;
  });
  if (url) redirect(url);
  revalidatePath("/guest");
});

/**
 * Self-service cancellation where the policy allows it, fee shown first (spec 10 §10.6). When it
 * costs something else by now, or somebody was faster, nothing is written and the page says so.
 */
export const cancelBookingAction = withGuestSession.outside<[FormData], void>(async (ctx, fd) => {
  const deps = await engineDeps();
  const shown = { feeMinor: Number(str(fd, "fee")), backMinor: Number(str(fd, "back")) };
  const no = await ctx
    .run((tx) => guestCancel(deps, tx, ctx.orgId, ctx.bookingId, shown))
    .then(() => null)
    .catch((e: unknown) => {
      if (e instanceof EngineError) return e.code;
      throw e;
    });
  if (no === "cost_changed") redirect("/guest?cancel=changed#cancel");
  revalidatePath("/guest");
});
