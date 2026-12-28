"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  conversationWith,
  doubleBookingsView,
  endHere,
  keepFree,
  leaveAsIs,
  letGo,
  nightsAtRisk,
  rebookingDraft,
  sameGuest,
  type DoubleBookingsView,
  type NightsAtRisk,
} from "@/server/double-bookings";
import { HttpProblem } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

/** Done, or why not: somebody else may have solved it, or booked the other home, a minute ago. */
export type Outcome = { ok: true } | { ok: false; code: string };
async function outcome(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500 && e.status !== 403)
      return { ok: false, code: e.code };
    throw e;
  } finally {
    // the page shows what is true now, also when it was not what the button said
    revalidatePath("/reservations", "layout");
    revalidatePath("/calendar", "layout");
    revalidatePath("/channels/calendars", "layout");
    revalidatePath("/");
  }
  return { ok: true };
}

export const loadDoubleBookings = withPermission<[{ move: string | null }], DoubleBookingsView>(
  "booking:read",
  { scope: "organization", audit: false },
  (ctx, q) => doubleBookingsView(ctx, q),
);

/** What the Today page says about it, under the same permission as the rest of that page. */
export const loadNightsAtRisk = withPermission<[], NightsAtRisk>(
  "report:read",
  { scope: "organization", audit: false },
  (ctx) => nightsAtRisk(ctx),
);

const draft = z.object({ threadId: id, propertyId: id, offer: id.nullable() });
/** The letter for the conversation that was just opened. Nothing is saved, nothing is sent. */
export const loadRebookingDraft = withPermission<
  [z.infer<typeof draft>],
  { text: string; offers: string | null } | null
>("message:send", { ...atProperty, schema: draft, audit: false }, (ctx, i) =>
  rebookingDraft(ctx, i),
);

const place = z.object({ propertyId: id, claimId: id, roomTypeId: id });
/** Closes the nights in another home, so that it is still there when the guest says yes. */
export const keepFreeAction = withPermission<[z.infer<typeof place>], Outcome>(
  "block:manage",
  { ...atProperty, schema: place, subject: (i) => ({ kind: "room_type", id: i.roomTypeId }) },
  (ctx, i) => outcome(() => keepFree(ctx, i)),
);

const kept = z.object({ propertyId: id, blockId: id });
export const letGoAction = withPermission<[z.infer<typeof kept>], Outcome>(
  "block:manage",
  { ...atProperty, schema: kept, subject: (i) => ({ kind: "unit_block", id: i.blockId }) },
  (ctx, i) => outcome(() => letGo(ctx, i)),
);

const same = z.object({ propertyId: id, entryId: id, bookingId: id });
/** The stay in the other site's calendar and the one here are one and the same. */
export const sameGuestAction = withPermission<[z.infer<typeof same>], Outcome>(
  "booking:modify",
  { ...atProperty, schema: same, subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  (ctx, i) => outcome(() => sameGuest(ctx, i)),
);

const theCase = z.object({ key: z.string().min(1).max(4_000) });
/** Somebody knows and has decided. The same permission as acknowledging the alert. */
export const leaveAsIsAction = withPermission<[z.infer<typeof theCase>], Outcome>(
  "booking:read",
  {
    scope: "organization",
    schema: theCase,
    subject: () => ({ kind: "alert", id: "double_booking" }),
  },
  (ctx, i) => outcome(() => leaveAsIs(ctx, i)),
);

const stayHere = z.object({ propertyId: id, claimId: id, bookingId: id });
/** The guest has another bed: the stay here ends, without a fee. */
export const endHereAction = withPermission<[z.infer<typeof stayHere>], Outcome>(
  "booking:cancel",
  { ...atProperty, schema: stayHere, subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  (ctx, i) => outcome(() => endHere(ctx, i)),
);

const letter = z.object({ propertyId: id, bookingId: id, offer: id.nullable() });
/** Opens the conversation with a letter ready to be read, changed and sent. Sends nothing. */
export const writeToGuestAction = withPermission<[z.infer<typeof letter>], Outcome>(
  "message:send",
  { ...atProperty, schema: letter, subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  (ctx, i) =>
    outcome(async () => {
      const thread = await conversationWith(ctx, i);
      ctx.goTo(`/inbox?view=all&thread=${thread}&offer=${i.offer ?? "none"}`);
    }),
);
