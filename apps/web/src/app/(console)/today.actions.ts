"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { giveRepair } from "@/server/repairs";
import { withPermission } from "@/server/with-permission";
import {
  answerGuest,
  emptyNightPrices,
  giveCleans,
  loadTodayView,
  markStay,
  restoreStay,
  sendAgain,
  setEmptyNightPrices,
  takeCleansBack,
  waitingGuests,
  type CleanerPick,
  type EmptyPlace,
  type StayStep,
  type TodayView,
  type WaitingGuest,
} from "@/server/today";

/**
 * Today (spec 11 §11.2a), for the owner-operator and the operations manager (spec 02): every fix
 * has its own permission, so somebody who may not do a thing is not offered it and cannot do it.
 */
const uuid = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const everywhere = { scope: "organization" as const };
const inProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

export const loadTodayAction = withPermission<[], TodayView>(
  "report:read",
  { ...everywhere, audit: false },
  async (ctx) => loadTodayView(ctx),
);

const picks = z
  .array(z.object({ taskId: uuid, cleanerId: uuid }))
  .min(1)
  .max(300);

/** OPS-9: give the cleans that have nobody to the people shown. */
export const giveCleansAction = withPermission<
  [CleanerPick[]],
  { given: CleanerPick[]; gone: number }
>("turnover:assign", { ...everywhere, schema: picks }, async (ctx, i) => {
  const r = await giveCleans(ctx, i);
  revalidatePath("/operations");
  return r;
});

export const takeCleansBackAction = withPermission<[CleanerPick[]], number>(
  "turnover:assign",
  { ...everywhere, schema: picks },
  async (ctx, i) => {
    const n = await takeCleansBack(ctx, i);
    revalidatePath("/operations");
    return n;
  },
);

/** The empty nights of the coming week with a better price for each. Changes nothing. */
export const emptyNightsAction = withPermission<[], EmptyPlace[]>(
  "ari:read",
  { ...everywhere, audit: false },
  async (ctx) => emptyNightPrices(ctx),
);

const prices = z.object({
  how: z.enum(["tips", "mine"]),
  nights: z
    .array(
      z.object({
        ratePlanId: uuid,
        date: day,
        nowMinor: z.number().int().positive(),
        toMinor: z.number().int().positive(),
        minStay: z.number().int().min(1).max(365).nullable(),
      }),
    )
    .min(1)
    .max(500),
});

export const setEmptyNightsAction = withPermission<
  [z.infer<typeof prices>],
  Awaited<ReturnType<typeof setEmptyNightPrices>>
>("ari:update_rate", { ...everywhere, schema: prices }, async (ctx, i) => {
  const r = await setEmptyNightPrices(ctx, i);
  revalidatePath("/calendar");
  return r;
});

/** The most urgent conversations, with the reply already written (spec 09 §9.2a). */
export const waitingGuestsAction = withPermission<[], WaitingGuest[]>(
  "message:read",
  { ...everywhere, audit: false },
  async (ctx) => waitingGuests(ctx),
);

const reply = z.object({
  threadId: uuid,
  propertyId: uuid,
  body: z.string().trim().min(1).max(8000),
  asks: z.array(z.string().max(40)).max(20),
});

/** Leaves after half a minute; until then `waitingReplyAction` takes it back. */
export const answerGuestAction = withPermission<[z.infer<typeof reply>], { messageId: string }>(
  "message:send",
  {
    ...inProperty,
    schema: reply,
    subject: (i) => ({ kind: "message_thread", id: i.threadId }),
    redact: ["body"],
  },
  async (ctx, i) => {
    const r = await answerGuest(ctx, i);
    revalidatePath("/inbox");
    return r;
  },
);

const place = z.object({ propertyId: uuid });

/** Send the nights a channel refused, or shows differently, once more. */
export const sendAgainAction = withPermission<[z.infer<typeof place>], number>(
  "ari:force_resync",
  { ...inProperty, schema: place },
  async (ctx, i) => sendAgain(ctx, i.propertyId),
);

const repair = z.object({ issueId: uuid, to: uuid.nullable(), from: uuid.nullable() });

/** Give a repair to a person; the same call with the two swapped takes it back. */
export const giveRepairAction = withPermission<[z.infer<typeof repair>], boolean>(
  "maintenance:assign",
  {
    ...everywhere,
    schema: repair,
    subject: (i) => ({ kind: "maintenance_issue", id: i.issueId }),
  },
  async (ctx, i) => {
    const given = await giveRepair(ctx, i);
    revalidatePath("/operations");
    return given !== null;
  },
);

const stay = z.object({
  propertyId: uuid,
  bookingId: uuid,
  state: z.enum(["checked_in", "checked_out"]),
});

/** "Arrived" and "Left", for every room of a booking at once. */
export const markStayAction = withPermission<[z.infer<typeof stay>], StayStep[]>(
  "booking:check_in_out",
  { ...inProperty, schema: stay, subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  async (ctx, i) => markStay(ctx, i),
);

const back = z.object({
  propertyId: uuid,
  bookingId: uuid,
  steps: z
    .array(
      z.object({
        roomId: uuid,
        state: z.enum(["expected", "checked_in", "checked_out"]),
        unitStatus: z.string().max(40).nullable(),
      }),
    )
    .min(1)
    .max(50),
});

export const restoreStayAction = withPermission<[z.infer<typeof back>], void>(
  "booking:check_in_out",
  { ...inProperty, schema: back, subject: (i) => ({ kind: "booking", id: i.bookingId }) },
  async (ctx, i) => restoreStay(ctx, i),
);
