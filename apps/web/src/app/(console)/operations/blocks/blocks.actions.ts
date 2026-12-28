"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ROOM_STATES } from "@pms/core";
import { container } from "@/server/container";
import { restoreBlock, roomsNow, setRoomState, type Blocked } from "@/server/rooms";
import { withPermission } from "@/server/with-permission";

const inProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};

/** Every room with its state, and the nights kept off sale from today on (spec 08 §8.11). */
export const loadRooms = withPermission<[], Awaited<ReturnType<typeof roomsNow>>>(
  "block:manage",
  { scope: "organization", audit: false },
  async (ctx) => roomsNow(ctx, (await container()).clock.now().epochMilliseconds),
);

const stateInput = z.object({ propertyId: z.uuid(), unitId: z.uuid(), state: z.enum(ROOM_STATES) });

/** What somebody found a room to be; answers what it was and the stays still to come in it. */
export const roomStateAction = withPermission<
  [z.infer<typeof stateInput>],
  { was: string; stays: number }
>(
  "unit:update_status",
  { ...inProperty, schema: stateInput, subject: (i) => ({ kind: "unit", id: i.unitId }) },
  async (ctx, i) => {
    const r = await setRoomState(ctx, i);
    revalidatePath("/operations/blocks");
    revalidatePath("/front-desk");
    return r;
  },
);

const blockOf = z.object({ propertyId: z.uuid(), blockId: z.uuid() });

/** Undo of "back on sale". */
export const restoreBlockAction = withPermission<[z.infer<typeof blockOf>], Blocked>(
  "block:manage",
  { ...inProperty, schema: blockOf, subject: (i) => ({ kind: "unit_block", id: i.blockId }) },
  async (ctx, i) => {
    const r = await restoreBlock(ctx, i.propertyId, i.blockId);
    revalidatePath("/operations/blocks");
    return r;
  },
);
