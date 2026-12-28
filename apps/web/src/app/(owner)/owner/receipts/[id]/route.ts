import { isId } from "@/lib/from-address";
import { ownScope } from "@/server/owner-scope";
import { owners, portalOwner } from "@/server/owners";
import { receiptResponse } from "@/server/receipts";
import { withPermission } from "@/server/with-permission";

/** The receipt of something billed to this owner, and of nothing else (spec 17 §17.5). */
export const GET = withPermission.route<{ id: string }>(
  "expense:read",
  { ...ownScope, input: (_req, { id }) => ({ id: String(id) }) },
  async (ctx, { id }) => {
    const [o, repo] = [await portalOwner(ctx), await owners(ctx)];
    const billed = isId(id)
      ? await repo.listExpenses({ id, ownerId: o.id, state: "approved" })
      : [];
    return receiptResponse(billed[0]?.statementId ? await repo.receipt(id) : null);
  },
);
