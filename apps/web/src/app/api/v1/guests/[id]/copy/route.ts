import { fileResponse } from "@/server/csv";
import { notFound } from "@/server/errors";
import { copyFor } from "@/server/guests";
import { withPermission } from "@/server/with-permission";

interface Asked {
  id: string;
  notes: boolean;
}

/**
 * Everything on file about one guest as a file another program can read (spec 08 GST-7): what a
 * guest may ask for in "a commonly used and machine-readable format". `?notes=0` leaves out what the
 * team wrote for itself.
 */
export const GET = withPermission.route<Asked>(
  "booking:read_pii",
  {
    scope: "organization",
    input: (req, params) => ({
      id: String(params.id),
      notes: new URL(req.url).searchParams.get("notes") !== "0",
    }),
    subject: ({ id }) => ({ kind: "guest_copy", id }),
  },
  async (ctx, { id, notes }) => {
    const v = await copyFor(ctx, id, { notes });
    if (!v) throw notFound();
    const { madeAt, by, copy, given, kept } = v;
    const about = { madeAt, by, given, keptMonths: kept.guests, keptUntil: kept.until };
    return fileResponse({
      name: `guest-${v.person.slice(-8)}.json`,
      type: "application/json; charset=utf-8",
      content: JSON.stringify({ about, ...copy }, null, 2),
    });
  },
);
