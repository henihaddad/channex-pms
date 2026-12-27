"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { RoomMove } from "@pms/core";
import { withPermission } from "@/server/with-permission";
import {
  assignWaiting,
  blockRoom,
  lockRoom,
  moveRooms,
  unblockRoom,
  type RoomsMoved,
} from "@/server/rooms";
import {
  changeStay,
  quoteStayChange,
  undoStayChange,
  type StayChanged,
  type StayQuote,
} from "@/server/stays";
import { stayCard, type StayCard } from "@/server/stay-card";

const uuid = z.string().uuid();
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Every action here works inside one property, named in its input and checked by its queries. */
const inProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

const movesInput = z.object({
  propertyId: uuid,
  moves: z
    .array(z.object({ bookingRoomId: uuid, unitId: uuid.nullable() }))
    .min(1)
    .max(200),
});

/** Drag a booking to another room, or let two trade rooms (CAL-12). The answer carries its undo. */
export const moveRoomsAction = withPermission<[z.infer<typeof movesInput>], RoomsMoved>(
  "booking:assign_unit",
  { ...inProperty, schema: movesInput },
  async (ctx, i) => moveRooms(ctx, i.propertyId, i.moves),
);

const lockInput = z.object({ propertyId: uuid, bookingRoomId: uuid, locked: z.boolean() });

/** "Guest was promised this room": nothing moves the stay until it is unlocked. */
export const lockRoomAction = withPermission<[z.infer<typeof lockInput>], void>(
  "booking:assign_unit",
  { ...inProperty, schema: lockInput },
  async (ctx, i) => lockRoom(ctx, i.propertyId, i.bookingRoomId, i.locked),
);

const propertyInput = z.object({ propertyId: uuid });

/** A room for every stay that waits for one. */
export const assignWaitingAction = withPermission<
  [z.infer<typeof propertyInput>],
  { assigned: number; left: number; undo: RoomMove[] }
>("booking:assign_unit", { ...inProperty, schema: propertyInput }, async (ctx, i) =>
  assignWaiting(ctx, i.propertyId),
);

const cardInput = z.object({ propertyId: uuid, bookingRoomId: uuid });

export const stayCardAction = withPermission<[z.infer<typeof cardInput>], StayCard>(
  "booking:read",
  { ...inProperty, schema: cardInput, audit: false },
  async (ctx, i) => stayCard(ctx, i.propertyId, i.bookingRoomId),
);

const changeInput = z
  .object({ propertyId: uuid, bookingRoomId: uuid, from: iso, to: iso, unitId: uuid.optional() })
  .refine((i) => i.from < i.to, { path: ["to"] });

/** What other dates would cost, before anything changes. */
export const quoteStayAction = withPermission<[z.infer<typeof changeInput>], StayQuote>(
  "booking:modify",
  { ...inProperty, schema: changeInput, audit: false },
  async (ctx, i) => quoteStayChange(ctx, i),
);

const changeAgreed = changeInput.and(
  z.object({
    /** Everything the guest pays, fees and taxes inside. */
    totalMinor: z.number().int().min(0).max(1_000_000_000).nullable(),
    /** Mail the guest their new confirmation. */
    tell: z.boolean(),
  }),
);

export const changeStayAction = withPermission<[z.infer<typeof changeAgreed>], StayChanged>(
  "booking:modify",
  { ...inProperty, schema: changeAgreed },
  async (ctx, { totalMinor, tell, ...change }) => changeStay(ctx, change, totalMinor, tell),
);

const undoInput = z.object({
  propertyId: uuid,
  bookingId: uuid,
  bookingRoomId: uuid,
  revisionId: z.string().min(1).max(100),
  unitId: uuid.nullable(),
  discount: z
    .object({
      kind: z.enum(["monthly", "weekly", "early_bird", "last_minute", "code"]),
      bps: z.number().int().min(0).max(10_000).nullable(),
      code: z.string().max(60).nullable(),
      amountMinor: z.number().int().min(0),
    })
    .nullable(),
  told: z.boolean(),
});

export const undoStayAction = withPermission<[z.infer<typeof undoInput>], { ok: boolean }>(
  "booking:modify",
  { ...inProperty, schema: undoInput },
  async (ctx, i) => undoStayChange(ctx, i),
);

const blockInput = z
  .object({
    propertyId: uuid,
    unitId: uuid,
    from: iso,
    lastNight: iso,
    reason: z.enum(["maintenance", "owner_stay", "staff", "renovation"]),
    note: z.string().max(500).optional(),
  })
  .refine((i) => i.from <= i.lastNight, { path: ["lastNight"] });

/** Take a room off sale for some nights, from the calendar. */
export const blockRoomAction = withPermission<
  [z.infer<typeof blockInput>],
  { ok: true; blockId: string } | { ok: false; guest: string; room: string }
>("block:manage", { ...inProperty, schema: blockInput }, async (ctx, i) => {
  const r = await blockRoom(ctx, i);
  if (r.ok) revalidatePath("/operations/blocks");
  return r;
});

const unblockInput = z.object({ propertyId: uuid, blockId: uuid });

export const unblockRoomAction = withPermission<[z.infer<typeof unblockInput>], void>(
  "block:manage",
  { ...inProperty, schema: unblockInput },
  async (ctx, i) => {
    await unblockRoom(ctx, i.propertyId, i.blockId);
    revalidatePath("/operations/blocks");
  },
);
