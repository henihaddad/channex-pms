import { DrizzleCleaningRepository } from "@pms/db";
import { addCleanPhoto } from "@pms/jobs";
import { asCleaner } from "@/server/clean-link";
import { photoBody, photoItem, photoKept } from "@/server/clean-photos";
import { publicRoute } from "@/server/public";

const UUID = /^[0-9a-f-]{36}$/i;

/** OPS-8: a photo from a cleaner's page, `?job=<clean>&item=<checklist item>`, the JPEG as the body. */
export const POST = publicRoute("cleaner_link", async (req, { token }) => {
  const taskId = req.nextUrl.searchParams.get("job") ?? "";
  const itemKey = photoItem(req);
  const bytes = await photoBody(req);
  const kept = await asCleaner(String(token), async ({ deps, tx, orgId, cleaner }) => {
    const repo = new DrizzleCleaningRepository(tx, orgId, deps.crypto);
    return UUID.test(taskId) && (await repo.lockJob(taskId, cleaner.id))
      ? addCleanPhoto(deps, tx, orgId, { taskId, itemKey, bytes })
      : null;
  });
  return photoKept(kept);
});
