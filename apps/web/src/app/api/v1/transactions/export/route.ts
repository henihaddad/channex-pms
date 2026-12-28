import { movementsCsv } from "@pms/jobs";
import { portfolioToday } from "@/server/today";
import { movementFilter } from "@/app/(console)/financials/movement-filter";
import { container } from "@/server/container";
import { withPermission } from "@/server/with-permission";
import type { z } from "zod";

/** The transactions of a month, a home or a kind as a file for whoever keeps the books (FIN-6). */
export const GET = withPermission.route<z.output<typeof movementFilter>>(
  "export:execute",
  {
    scope: "organization",
    also: () => "statement:read",
    input: (req) => movementFilter.parse(Object.fromEntries(req.nextUrl.searchParams)),
    subject: () => ({ kind: "export", id: "transactions" }),
  },
  async (ctx, filter) => {
    const c = await container();
    const name = `transactions-${filter.month ?? (await portfolioToday(ctx)).toString()}`;
    return new Response(await movementsCsv(c, ctx.tx, filter), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name}.csv"`,
      },
    });
  },
);
