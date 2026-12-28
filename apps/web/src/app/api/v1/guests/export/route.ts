import { guestAddress, type GuestAddress } from "@/lib/guest-address";
import { csvFile } from "@/server/csv";
import { forbidden } from "@/server/errors";
import { guestRows } from "@/server/exports";
import { guestsOf } from "@/server/guests";
import { portfolioToday } from "@/server/portfolio-day";
import { withPermission } from "@/server/with-permission";

/**
 * The guest list as it is filtered on the page, as CSV with contact details: guest PII, so
 * `booking:read_pii`, never for an impersonating operator, and a file, so `export:execute` too.
 * What was searched for may be a name: the log keeps only that somebody took the list.
 */
export const GET = withPermission.route<GuestAddress>(
  "booking:read_pii",
  {
    scope: "organization",
    input: (req) => guestAddress(Object.fromEntries(new URL(req.url).searchParams)),
    subject: () => ({ kind: "export", id: "guests" }),
    redact: ["q"],
  },
  async (ctx, { pill, order, q }) => {
    if (!ctx.can("export:execute")) throw forbidden("export:execute", "role");
    const guests = await guestsOf(ctx);
    const today = await portfolioToday(ctx);
    const all = await guests.all({ today, pill, order, q, contacts: true });
    const contacts = await guests.contacts(all.map((g) => g.id));
    return csvFile(`guests-${today}`, guestRows(all, contacts));
  },
);
