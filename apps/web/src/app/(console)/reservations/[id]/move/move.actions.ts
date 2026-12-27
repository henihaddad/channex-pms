"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import type { MoveResult } from "@pms/jobs";
import { DrizzleAnalyticsRepository, rawRows, sql } from "@pms/db";
import { goTo, withPermission, type ActorCtx } from "@/server/with-permission";
import { moveBackFor, moveFor, moveView, type MoveView } from "@/server/moves";
import { HttpProblem } from "@/server/errors";
import { listWords, nightsWords, stretches } from "@/lib/nights";

/** Moving a stay (spec 08 §8.4b) and leaving a double booking as it is (spec 06 §6.2b). */

export const loadMove = withPermission<
  [{ bookingId: string; bookingRoomId?: string | undefined }],
  MoveView
>("booking:read", { scope: "organization", audit: false }, async (ctx, i) => moveView(ctx, i));

export interface MoveState {
  error?: string;
}

/** The property the stay is in now, as the form was drawn with it. */
const from = (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) });
const booking = (fd: FormData) => ({ kind: "booking", id: String(fd.get("bookingId")) });

async function stillThere(ctx: ActorCtx, fd: FormData): Promise<string> {
  const bookingId = String(fd.get("bookingId"));
  const [b] = await rawRows<{ here: boolean }>(
    ctx.tx,
    sql`select property_id = ${String(fd.get("propertyId"))} as here from booking where id = ${bookingId}`,
  );
  if (!b?.here) throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  return bookingId;
}

async function whyNot(ctx: ActorCtx, r: MoveResult & { ok: false }): Promise<MoveState> {
  const t = await getTranslations({ locale: ctx.locale, namespace: "reservations.move" });
  // what the page shows is out of date: the list comes back without the place that is gone
  revalidatePath("/reservations/[id]/move", "page");
  return {
    error: t(`problem.${r.problem}`, {
      nights: listWords(
        stretches(r.nights ?? []).map((n) => nightsWords(n, ctx.locale)),
        ctx.locale,
      ),
    }),
  };
}

const done = (bookingId: string) => {
  for (const path of [`/reservations/${bookingId}`, "/reservations", "/calendar", "/"])
    revalidatePath(path);
  return goTo(`/reservations/${bookingId}`);
};

export const moveStayAction = withPermission<[MoveState, FormData], MoveState>(
  "booking:modify",
  {
    scope: "property",
    resolveScope: (_p, fd) => from(fd),
    subject: (_p, fd) => booking(fd),
    auditInput: (_p, fd) => ({
      from: fd.get("propertyId"),
      to: fd.get("roomTypeId"),
      keepClosed: fd.get("keepClosed") === "on",
    }),
  },
  async (ctx, _prev, fd) => {
    const bookingId = await stillThere(ctx, fd);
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
  {
    scope: "property",
    resolveScope: (_p, fd) => from(fd),
    subject: (_p, fd) => booking(fd),
    auditInput: (_p, fd) => ({ from: fd.get("propertyId"), back: true }),
  },
  async (ctx, _prev, fd) => {
    const bookingId = await stillThere(ctx, fd);
    const r = await moveBackFor(ctx, bookingId);
    return r.ok ? done(bookingId) : whyNot(ctx, r);
  },
);

/** "It is fine, leave it": the alert goes quiet and comes back only when the stays change. */
export const acceptClashAction = withPermission<[FormData], void>(
  "booking:modify",
  { scope: "property", resolveScope: from, subject: booking },
  async (ctx, fd) => {
    const bookingId = await stillThere(ctx, fd);
    await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).setAlertState(
      String(fd.get("alertId")),
      "acknowledged",
      ctx.userId,
    );
    return done(bookingId);
  },
);
