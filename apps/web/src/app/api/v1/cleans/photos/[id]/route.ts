import { DrizzleCleaningRepository } from "@pms/db";
import { photoResponse } from "@/server/clean-photos";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

const UUID = /^[0-9a-f-]{36}$/i;

/** OPS-8: a photo of a clean, for the team that has to answer a complaint. */
export const GET = withPermission.route<{ id: string }>(
  "turnover:read",
  { scope: "organization", audit: false, input: (_req, { id }) => ({ id: String(id) }) },
  async (ctx, { id }) => {
    const { crypto } = await container();
    const repo = new DrizzleCleaningRepository(ctx.tx, ctx.orgId, crypto);
    const photo = UUID.test(id) ? await repo.photo(id) : null;
    if (!photo) throw notFound();
    return photoResponse(photo.bytes);
  },
);
