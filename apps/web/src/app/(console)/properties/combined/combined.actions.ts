"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  combinedListingsView,
  previewCombined,
  saveCombined,
  type CombinedInput,
  type CombinedListingsView,
  type CombinedPreview,
} from "@/server/combined-listings";
import { HttpProblem } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
const combination = z.object({
  wholeId: id,
  parts: z
    .array(z.object({ partId: id, needs: z.number().int().min(1).max(999) }))
    .min(1)
    .max(100),
});
// the listings can belong to different properties, so it takes somebody who may change them all
const org = { scope: "organization" as const };

const changed = () => {
  revalidatePath("/properties/combined", "layout");
  revalidatePath("/calendar", "layout");
  revalidatePath("/reservations", "layout");
};

export const loadCombinedListings = withPermission<[], CombinedListingsView>(
  "room_type:read",
  { ...org, audit: false },
  (ctx) => combinedListingsView(ctx),
);

/** The same for the form that changes them: somebody who may not is told so before they fill it in. */
export const loadCombinedForm = withPermission<[], CombinedListingsView>(
  "room_type:update",
  { ...org, audit: false },
  (ctx) => combinedListingsView(ctx),
);

/** What saving would do to the calendar. Reads only. */
export const previewCombinedAction = withPermission<[CombinedInput], CombinedPreview>(
  "room_type:update",
  { ...org, schema: combination, audit: false },
  (ctx, i) => previewCombined(ctx, i),
);

export const saveCombinedAction = withPermission<
  [CombinedInput],
  { ok: true } | { ok: false; code: string }
>(
  "room_type:update",
  { ...org, schema: combination, subject: (i) => ({ kind: "room_type", id: i.wholeId }) },
  async (ctx, i) => {
    try {
      const { found } = await saveCombined(ctx, i);
      // stays that want the same beds are the next thing to look at, not something to find later
      ctx.goTo(found > 0 ? "/reservations/double-bookings" : "/properties/combined");
    } catch (e) {
      if (e instanceof HttpProblem && e.status === 422) return { ok: false, code: e.code };
      throw e;
    }
    changed();
    return { ok: true };
  },
);

/** Every listing is sold on its own again. */
export const takeApartAction = withPermission<[FormData], void>(
  "room_type:update",
  { ...org, subject: (fd) => ({ kind: "room_type", id: String(fd.get("wholeId")) }) },
  async (ctx, fd) => {
    await saveCombined(ctx, { wholeId: id.parse(fd.get("wholeId")), parts: [] });
    changed();
    ctx.goTo("/properties/combined");
  },
);
