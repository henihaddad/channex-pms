"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { settleGuest, type MoveResult } from "@pms/jobs";
import { DrizzleAnalyticsRepository } from "@pms/db";
import { canBeOneGuest } from "@/lib/clash";
import { nightRuns } from "@/lib/format";
import { assertBookingInProperty, aboutBooking } from "@/server/booking-scope";
import { opsDeps } from "@/server/container";
import {
  clashesOf,
  mayMove,
  moveBackFor,
  moveFor,
  moveView,
  writeAboutMove,
  type MoveView,
} from "@/server/moves";
import { goTo, withPermission, type ActorCtx } from "@/server/with-permission";

/** Moving a stay (spec 08 §8.4b) and leaving a double booking as it is (spec 06 §6.2b). */

export const loadMove = withPermission<
  [{ bookingId: string; bookingRoomId?: string | undefined }],
  MoveView
>("booking:read", { scope: "organization", audit: false }, async (ctx, i) => moveView(ctx, i));

export interface MoveState {
  error?: string;
}

/** The property the stay is in now, as the form was drawn with it. */
const aboutStay = {
  scope: "property" as const,
  resolveScope: (_p: MoveState, fd: FormData) => aboutBooking.resolveScope(fd),
  subject: (_p: MoveState, fd: FormData) => aboutBooking.subject(fd),
};

async function whyNot(ctx: ActorCtx, r: MoveResult & { ok: false }): Promise<MoveState> {
  const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.move" });
  // what the page shows is out of date: the list comes back without the place that is gone
  revalidatePath("/reservations/[id]/move", "page");
  return { error: t(`problem.${r.problem}`, { nights: nightRuns(r.nights ?? [], ctx.locale) }) };
}

const done = (bookingId: string) => {
  for (const path of [`/reservations/${bookingId}`, "/reservations", "/calendar", "/"])
    revalidatePath(path);
  return goTo(`/reservations/${bookingId}`);
};

export const moveStayAction = withPermission<[MoveState, FormData], MoveState>(
  "booking:modify",
  {
    ...aboutStay,
    auditInput: (_p, fd) => ({
      from: fd.get("propertyId"),
      to: fd.get("roomTypeId"),
      keepClosed: fd.get("keepClosed") === "on",
    }),
  },
  async (ctx, _prev, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const r = await moveFor(ctx, {
      bookingId,
      bookingRoomId: String(fd.get("bookingRoomId") ?? "") || undefined,
      roomTypeId: String(fd.get("roomTypeId")),
      keepClosed: fd.get("keepClosed") === "on",
    });
    return r.ok ? done(bookingId) : whyNot(ctx, r);
  },
);

export const moveBackAction = withPermission<[MoveState, FormData], MoveState>(
  "booking:modify",
  { ...aboutStay, auditInput: (_p, fd) => ({ from: fd.get("propertyId"), back: true }) },
  async (ctx, _prev, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const r = await moveBackFor(ctx, bookingId);
    return r.ok ? done(bookingId) : whyNot(ctx, r);
  },
);

/** "Tell Ana": the news is written into their conversation, for the host to read and to send. */
export const tellGuestAction = withPermission<[FormData], void>(
  "message:send",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    return goTo(`/inbox?view=all&thread=${await writeAboutMove(ctx, bookingId)}`);
  },
);

/**
 * "It is the same guest": what a linked calendar shows on these nights is this stay, so the nights
 * count once (spec 06 §6.7a, LINK-4). It holds for as long as the stay is here.
 */
export const sameGuestAction = withPermission<[FormData], void>(
  "booking:modify",
  { ...aboutBooking, auditInput: (fd) => ({ sameGuestAs: fd.get("entryId") }) },
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const there = (await clashesOf(ctx, bookingId))
      .flatMap((c) => c.stays.filter((s) => canBeOneGuest(c, s, bookingId)))
      .find((s) => s.link !== null && s.entryId === fd.get("entryId"));
    if (there?.link && mayMove(ctx, there.propertyId))
      await settleGuest(await opsDeps(ctx.log), ctx.tx, ctx.orgId, there.entryId, {
        same: true,
        bookingId,
      });
    return done(bookingId);
  },
);

/** "It is fine, leave it": the alert goes quiet and comes back only when the stays change. */
export const acceptClashAction = withPermission<[FormData], void>(
  "booking:modify",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const looked = (await clashesOf(ctx, bookingId)).find((c) => c.alertId === fd.get("alertId"));
    // another alert than the one on the page: the stays have changed, and that needs a new look
    if (looked?.alertId)
      await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).setAlertState(
        looked.alertId,
        "acknowledged",
        ctx.userId,
      );
    return done(bookingId);
  },
);
