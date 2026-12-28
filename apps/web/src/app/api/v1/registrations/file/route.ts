import { reportFile } from "@/server/check-in-desk";
import { badRequest } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

/**
 * The file one unit's authority takes on its own upload page (spec 10 §10.6a). It holds what
 * guests answered, so `booking:read_pii`, audited; making it reports nobody.
 */
export const GET = withPermission.route<{ unit: string }>(
  "booking:read_pii",
  {
    scope: "organization",
    input: (req) => {
      const unit = req.nextUrl.searchParams.get("unit") ?? "";
      if (!/^(?:siba|ses|alloggiati):[\w:-]{1,60}$/.test(unit)) throw badRequest("Unknown unit");
      return { unit };
    },
    subject: (i) => ({ kind: "registration_file", id: i.unit }),
  },
  async (ctx, i) => {
    const { file } = await reportFile(ctx, i.unit);
    return new Response(file.body, {
      headers: {
        "content-type": file.mime,
        "content-disposition": `attachment; filename="${file.name}"`,
        "cache-control": "no-store",
      },
    });
  },
);
