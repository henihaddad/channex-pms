import { transactions, type TransactionFilter } from "@pms/jobs";
import { transactionFilter } from "@/lib/transaction-filter";
import { csvFile } from "@/server/csv";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";
import { transactionRows } from "@/server/exports";

/** RES-2: every list exportable under export:execute. The transactions as filtered on the page. */
export const GET = withPermission.route<Omit<TransactionFilter, "limit">>(
  "export:execute",
  {
    scope: "organization",
    input: (req) => transactionFilter(Object.fromEntries(req.nextUrl.searchParams)),
    subject: () => ({ kind: "export", id: "transactions" }),
  },
  async (ctx, filter) => {
    if (!ctx.can("statement:read"))
      throw new HttpProblem(403, "forbidden", "Your role does not show money movements");
    const c = await container();
    const { rows } = await transactions(c, ctx.tx, ctx.orgId, { ...filter, limit: 20_000 });
    return csvFile(`transactions-${c.clock.today("UTC").toString()}`, transactionRows(rows));
  },
);
