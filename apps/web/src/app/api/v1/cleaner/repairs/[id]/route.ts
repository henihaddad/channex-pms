import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { stepRepair, type MyRepairStep } from "@/server/repairs";

const schema = z.object({
  state: z.enum(["in_progress", "closed"]),
  outcome: z.string().max(2000).optional(),
  costMinor: z.int().min(0).max(1_000_000_000).optional(),
});

/** "I'm on it" and "it is fixed", from the phone's queue (OPS-6): sent twice, it counts once. */
export const PATCH = withPermission.route<MyRepairStep>(
  "maintenance:update",
  {
    scope: "organization",
    // whoever was given the repair, or whoever may change them all (`stepRepair`)
    ownRows: true,
    input: async (req, params) => ({
      issueId: z.uuid().parse(params.id),
      ...schema.parse(await req.json()),
    }),
    subject: (i) => ({ kind: "maintenance_issue", id: i.issueId }),
  },
  async (ctx, input) => Response.json(await stepRepair(ctx, input)),
);
