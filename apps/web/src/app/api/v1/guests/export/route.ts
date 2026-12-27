import { DrizzleReservationRepository, inTurn } from "@pms/db";
import { csvFile } from "@/server/csv";
import { guestRow } from "@/server/exports";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";

const COLUMNS = [
  "name",
  "email",
  "phone",
  "country",
  "language",
  "stays",
  "properties",
  "lifetime value",
  "booked via",
  "marketing consent",
];

/**
 * The guest list as CSV, contact details included: guest PII, so `booking:read_pii`, audited,
 * never available to an impersonating operator.
 */
export const GET = withPermission.route<Record<string, never>>(
  "booking:read_pii",
  { scope: "organization", input: () => ({}), subject: () => ({ kind: "export", id: "guests" }) },
  async (ctx) => {
    const c = await container();
    const today = c.clock.today("UTC").toString();
    const repo = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
    const guests = await inTurn(await repo.guestList(today), async (g) =>
      guestRow(g, await repo.guestPii(g.id)),
    );
    return csvFile(`guests-${today}`, [COLUMNS, ...guests]);
  },
);
