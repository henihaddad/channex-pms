import { answersTable } from "@/server/check-in-sheets";
import { badRequest } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What guests answered as a table, one line per person (spec 10 §10.6a): for a country whose
 * authority takes no file of ours. Of everybody who is in the house or arrives in the next seven
 * days, or between `from` and `to`. Guest data, so `booking:read_pii`, audited.
 */
export const GET = withPermission.route<{ from: string | null; to: string | null }>(
  "booking:read_pii",
  {
    scope: "organization",
    input: (req) => {
      const [from, to] = ["from", "to"].map((k) => req.nextUrl.searchParams.get(k));
      if ([from, to].some((d) => d && !DAY.test(d))) throw badRequest("Dates are YYYY-MM-DD");
      return { from: from || null, to: to || null };
    },
    subject: () => ({ kind: "export", id: "registrations" }),
  },
  async (ctx, i) => {
    const table = await answersTable(ctx, i.from, i.to);
    return new Response(table.body, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${table.name}"`,
        "cache-control": "no-store",
      },
    });
  },
);
