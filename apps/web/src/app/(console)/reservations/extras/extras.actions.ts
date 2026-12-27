"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import type { StayOfferSettings } from "@pms/core";
import { wishFrom } from "@/components/stay-extras-text";
import { HttpProblem } from "@/server/errors";
import {
  answerExtra,
  cancelExtra,
  clearStayOffers,
  extrasPage,
  giveExtra,
  saveStayOffers,
  setOfferMessage,
  stayExtrasPanel,
  type ExtrasPage,
  type StayExtrasPanel,
} from "@/server/stay-extras";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

/** What the page shows: done, or which rule said no. */
export type Outcome = { ok: true } | { ok: false; code: string };
async function outcome(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    await fn();
    revalidatePath("/reservations", "layout");
    revalidatePath("/inbox", "layout");
    return { ok: true };
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500) return { ok: false, code: e.code };
    throw e;
  }
}

export const loadExtras = withPermission<[{ listing: string | null }], ExtrasPage>(
  "booking:read",
  { scope: "organization", audit: false },
  (ctx, i) => extrasPage(ctx, i.listing),
);

export const loadStayExtras = withPermission<
  [{ propertyId: string; bookingId: string }],
  StayExtrasPanel | null
>("booking:read", { ...atProperty, audit: false }, async (ctx, i) => {
  const panel = await stayExtrasPanel(ctx, i.bookingId);
  return panel?.propertyId === i.propertyId ? panel : null;
});

/** What guests may buy and what it costs, like the extras and codes of the booking page. */
export const saveOffersAction = withPermission<[{ settings: StayOfferSettings }], Outcome>(
  "rate_plan:update",
  { scope: "organization", subject: () => ({ kind: "stay_offers", id: "portfolio" }) },
  (ctx, i) => outcome(() => saveStayOffers(ctx, null, i.settings)),
);

/** One listing with its own settings; `null` follows the others again. */
export const saveListingOffersAction = withPermission<
  [{ propertyId: string; settings: StayOfferSettings | null }],
  Outcome
>("rate_plan:update", atProperty, (ctx, i) =>
  outcome(() =>
    i.settings === null
      ? clearStayOffers(ctx, i.propertyId)
      : saveStayOffers(ctx, i.propertyId, i.settings),
  ),
);

const message = z.object({ which: z.enum(["arrival", "departure"]), on: z.boolean() });
export const setOfferMessageAction = withPermission<[z.infer<typeof message>], Outcome>(
  "automation:manage",
  {
    scope: "organization",
    schema: message,
    subject: (i) => ({ kind: "automation_rule", id: `stay_offers:${i.which}` }),
  },
  (ctx, i) =>
    outcome(async () => {
      const t = await getTranslations({ locale: ctx.locale, namespace: "stayExtras.messages" });
      await setOfferMessage(ctx, i.which, i.on, {
        template: t("templateName"),
        rule: t(`${i.which}.rule`),
      });
    }),
);

const answer = z.object({ propertyId: id, id, yes: z.boolean() });
export const answerExtraAction = withPermission<[z.infer<typeof answer>], Outcome>(
  "booking:modify",
  { ...atProperty, schema: answer, subject: (i) => ({ kind: "stay_extra", id: i.id }) },
  (ctx, i) => outcome(() => answerExtra(ctx, i)),
);

const cancel = z.object({ propertyId: id, id, tellGuest: z.boolean() });
export const cancelExtraAction = withPermission<[z.infer<typeof cancel>], Outcome>(
  "booking:modify",
  { ...atProperty, schema: cancel, subject: (i) => ({ kind: "stay_extra", id: i.id }) },
  (ctx, i) => outcome(() => cancelExtra(ctx, i)),
);

const give = z.object({
  propertyId: id,
  bookingId: id,
  kind: z.string(),
  pick: z.string(),
  quantity: z.number().int().min(1).max(20),
  amountMinor: z.number().int().min(0).nullable(),
  tellGuest: z.boolean(),
});
export const giveExtraAction = withPermission<[z.infer<typeof give>], Outcome>(
  "booking:modify",
  { ...atProperty, schema: give, subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  (ctx, i) =>
    outcome(async () => {
      const wish = wishFrom(i.kind, i.pick, i.quantity);
      if (!wish) throw new HttpProblem(400, "not_offered", "Pick a time, a night or an extra");
      await giveExtra(ctx, { ...i, wish });
    }),
);
