import { z } from "zod";
import { MINE, removeDevice } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

/** Switched off, here or from another device. */
export const DELETE = withPermission.route<string>(
  "notification:manage_own",
  { ...MINE, input: (_req, params) => z.uuid().parse(params.id) },
  async (ctx, id) => {
    await removeDevice(ctx, id);
    return new Response(null, { status: 204 });
  },
);
