import { z } from "zod";
import { Money, type CsvCell } from "@pms/core";
import { DrizzleReservationRepository } from "@pms/db";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { csvFile } from "@/server/csv";
import { portfolioToday } from "@/server/portfolio-day";

/** `said=yes`: only guests who may be written to with offers. */
const schema = z.object({ said: z.literal("yes").nullable() });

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
export const GET = withPermission.route<z.infer<typeof schema>>(
  "booking:read_pii",
  {
    scope: "organization",
    input: (req) => schema.parse({ said: new URL(req.url).searchParams.get("said") }),
    subject: () => ({ kind: "export", id: "guests" }),
  },
  async (ctx, { said }) => {
    const c = await container();
    const today = await portfolioToday(ctx);
    const repo = new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto);
    const rows: CsvCell[][] = [];
    for (const g of await repo.guestList(today)) {
      if (said === "yes" && !(g.consent && g.hasEmail)) continue;
      const pii = await repo.guestPii(g.id);
      rows.push([
        g.name,
        pii?.email,
        pii?.phone,
        g.country,
        g.language,
        g.stays,
        g.properties.join("; "),
        g.value
          .map((v) => `${v.currency} ${Money.of(v.amountMinor, v.currency).toDecimalString()}`)
          .join("; "),
        g.channels.join("; "),
        g.consent ? "yes" : "no",
      ]);
    }
    return csvFile(`guests-${today}`, [COLUMNS, ...rows]);
  },
);
