import { DrizzleCleaningRepository } from "@pms/db";
import { asCleaner } from "@/server/clean-link";
import { photoResponse } from "@/server/clean-photos";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";

const UUID = /^[0-9a-f-]{36}$/i;

/** A photo of one of the cleaner's own jobs, shown to them again on their page. */
export const GET = publicRoute("cleaner_link", async (_req, { token, id }) => {
  const bytes = await asCleaner(String(token), async ({ deps, tx, orgId, cleaner }) => {
    if (!UUID.test(String(id))) return null;
    const photo = await new DrizzleCleaningRepository(tx, orgId, deps.crypto).photo(String(id));
    return photo?.assigneeId === cleaner.id ? photo.bytes : null;
  });
  if (!bytes) throw notFound();
  return photoResponse(bytes);
});
