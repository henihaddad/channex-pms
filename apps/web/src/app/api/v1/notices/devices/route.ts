import { z } from "zod";
import { addDevice, MINE, noticeDevices } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

/** The devices that show their notifications, and the key a browser needs to become one. */
export const GET = withPermission.route<void>(
  "notification:manage_own",
  { ...MINE, input: () => undefined },
  async (ctx) =>
    Response.json(await noticeDevices(ctx), { headers: { "cache-control": "no-store" } }),
);

const schema = z.object({
  /** As the browser's `PushSubscription.toJSON()` writes it. */
  subscription: z.unknown(),
  zone: z.string().max(64).optional(),
  /** Sent without a click: only for a browser that has them on already. */
  renew: z.boolean().optional(),
  /** The address the browser had before, when it has given itself another one. */
  was: z.string().max(2048).optional(),
});

export const POST = withPermission.route<z.infer<typeof schema>>(
  "notification:manage_own",
  { ...MINE, input: async (req) => schema.parse(await req.json()) },
  async (ctx, input, req) => Response.json(await addDevice(ctx, input, req.nextUrl.origin)),
);
