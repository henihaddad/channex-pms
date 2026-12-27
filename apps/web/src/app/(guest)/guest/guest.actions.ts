"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { DrizzleBookingEngineRepository } from "@pms/db";
import {
  guestCancel,
  guestMessage,
  orderStayExtra,
  StayExtraError,
  withdrawStayExtra,
} from "@pms/jobs";
import { engineDeps } from "@/server/booking-engine";
import { withGuestSession } from "@/server/guest-session";
import { HttpProblem } from "@/server/errors";
import { extraDeps } from "@/server/stay-extras";
import { wishFrom } from "@/components/stay-extras-text";

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();

/** An offer can go between seeing and choosing it: the page then says so and shows what is left. */
async function stillPossible(take: (() => Promise<unknown>) | null): Promise<void> {
  try {
    if (!take) throw new StayExtraError("not_offered", "Not an offer of this page");
    await take();
  } catch (e) {
    if (e instanceof StayExtraError) redirect("/guest?extras=gone#extras");
    throw e;
  }
}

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
  await new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto).savePreCheckin(
    ctx.bookingId,
    {
      arrivalTime: str(fd, "arrivalTime") || null,
      idDocumentRef: null,
      preferences: str(fd, "preferences") || null,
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

/** An hour, a night or one of the host's extras (spec 10 §10.5a); what is gone is said, not failed on. */
export const orderExtraAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const kind = str(fd, "kind");
  const wish = wishFrom(kind, str(fd, "pick"));
  await stillPossible(
    wish &&
      (async () =>
        orderStayExtra(await extraDeps(), ctx.tx, ctx.orgId, {
          bookingId: ctx.bookingId,
          wish,
          source: "guest",
        })),
  );
  ctx.goTo(`/guest#offer-${kind}`);
});

/** The guest takes back what the host has not answered yet. */
export const withdrawExtraAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  await stillPossible(async () =>
    withdrawStayExtra(await extraDeps(), ctx.tx, ctx.orgId, ctx.bookingId, str(fd, "id")),
  );
  ctx.goTo(`/guest#offer-${str(fd, "kind")}`);
});

/** Self-service cancellation where the policy allows it, fee shown first (spec 10 §10.6). */
export const cancelBookingAction = withGuestSession<[], void>(async (ctx) => {
  const deps = await engineDeps();
  await guestCancel(deps, ctx.orgId, ctx.bookingId, (fn) => fn(ctx.tx));
  revalidatePath("/guest");
});
