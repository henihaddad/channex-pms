import type { Said } from "@/lib/report-address";
import { fileResponse } from "@/server/csv";
import { forbidden } from "@/server/errors";
import { transactionsFile } from "@/server/transactions";
import { withPermission } from "@/server/with-permission";

/**
 * The list of the page Transactions as a file, with the filter the page shows (spec 11 FIN-9): who
 * may read it also needs `export:execute` to take it out of the console. What was searched for may be
 * a name: the log keeps only that somebody took the list.
 */
export const GET = withPermission.route<Said>(
  "statement:read",
  {
    scope: "organization",
    input: (req) => Object.fromEntries(new URL(req.url).searchParams),
    subject: () => ({ kind: "transaction_list", id: "transactions" }),
    redact: ["q"],
  },
  async (ctx, said) => {
    if (!ctx.can("export:execute")) throw forbidden("export:execute", "role");
    return fileResponse(await transactionsFile(ctx, said, said.format === "csv" ? "csv" : "xlsx"));
  },
);
