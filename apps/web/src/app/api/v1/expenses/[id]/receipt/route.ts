import { isId } from "@/lib/from-address";
import { notFound } from "@/server/errors";
import { owners } from "@/server/owners";
import { receiptOf, receiptResponse } from "@/server/receipts";
import { withPermission } from "@/server/with-permission";

/** STMT-1: the paper behind an expense, for the team. */
export const GET = withPermission.route<{ id: string }>(
  "expense:read",
  { scope: "organization", audit: false, input: (_req, { id }) => ({ id: String(id) }) },
  async (ctx, { id }) => receiptResponse(isId(id) ? await (await owners(ctx)).receipt(id) : null),
);

/** Adds it, or puts a better one in its place: `?property=<id>&name=<file>`, the file as the body. */
export const PUT = withPermission.route<{ id: string; propertyId: string }>(
  "expense:create",
  {
    scope: "property",
    resolveScope: ({ propertyId }) => ({ kind: "property", id: propertyId }),
    subject: ({ id }) => ({ kind: "owner_expense", id }),
    input: (req, { id }) => ({
      id: String(id),
      propertyId: req.nextUrl.searchParams.get("property") ?? "",
    }),
  },
  async (ctx, { id, propertyId }, req) => {
    if (!isId(id) || !isId(propertyId)) throw notFound();
    const file = await receiptOf(req);
    if (!(await (await owners(ctx)).keepReceipt(id, propertyId, file, ctx.userId)))
      throw notFound();
    return new Response(null, { status: 204 });
  },
);
