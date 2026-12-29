import { createHash } from "node:crypto";
import { getTranslations } from "next-intl/server";
import { CLEAN_PHOTOS, isJpeg, photoTaken } from "@pms/core";
import { DrizzleCleanPhotoRepository, DrizzleOperationsRepository, type ShownPhoto } from "@pms/db";
import { container } from "./container";
import { HttpProblem, notFound, Refusal } from "./errors";
import { theirClean } from "./ops";
import type { ActorCtx } from "./with-permission";

const photos = (ctx: ActorCtx) => new DrizzleCleanPhotoRepository(ctx.tx, ctx.orgId);

/**
 * The bytes of an upload, never more than we take: what is announced as larger is not read at all,
 * and what turns out to be is not read to its end.
 */
export async function photoBytes(req: Request): Promise<Uint8Array> {
  const tooLarge = () => new HttpProblem(413, "too_large", "This photo is too large");
  if (Number(req.headers.get("content-length") ?? 0) > CLEAN_PHOTOS.bytes) throw tooLarge();
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
    size += part.value.length;
    if (size > CLEAN_PHOTOS.bytes) {
      await reader?.cancel();
      throw tooLarge();
    }
    parts.push(part.value);
  }
  return Buffer.concat(parts);
}

/** A photo as the phone sends it (spec 08 OPS-8), under an id of its own. */
export interface PhotoFromClean {
  taskId: string;
  id: string;
  /** The step of the list it proves, or the problem it shows; neither of both: the home. */
  item: string | null;
  problem: string | null;
  taken: string;
  bytes: Uint8Array;
}

/** What was photographed at a clean of theirs, also hours later: a phone sends it with a signal. */
export async function addPhoto(ctx: ActorCtx, p: PhotoFromClean): Promise<{ id: string }> {
  const task = await theirClean(ctx, p.taskId);
  const t = await getTranslations("cleaner.errors");
  if (!isJpeg(p.bytes)) throw new Refusal(422, "not_a_photo", t("notAPhoto"));
  const known = task.photos.some((x) => x.id === p.id);
  if (!known && task.photos.length >= CLEAN_PHOTOS.perClean)
    throw new Refusal(422, "too_many", t("tooManyPhotos"));
  if (p.problem) {
    const told = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).problemsAt([task]);
    if (!told.some((x) => x.id === p.problem))
      throw new Refusal(404, "not_found", t("problemGone"));
  }
  const id = await photos(ctx).add({
    ...{ id: p.id, taskId: task.id, itemKey: p.item, issueId: p.problem, bytes: p.bytes },
    sha256: createHash("sha256").update(p.bytes).digest("hex"),
    takenBy: ctx.userId,
    takenAt: photoTaken(p.taken, (await container()).clock.now().epochMilliseconds),
  });
  if (id === null) throw new HttpProblem(409, "id_taken", "This id is in use");
  return { id };
}

/** Taken by mistake: gone, while the clean is not finished. Of a finished one every photo stays. */
export async function removePhoto(
  ctx: ActorCtx,
  { taskId, id }: { taskId: string; id: string },
): Promise<void> {
  const task = await theirClean(ctx, taskId);
  if (task.state === "done" || task.state === "inspected") {
    const t = await getTranslations("cleaner.errors");
    throw new Refusal(409, "over", t("photoStays"));
  }
  await photos(ctx).remove(taskId, id);
}

/**
 * The office takes one away for good, also of a finished clean: somebody is in the picture, or
 * something a guest left. The activity log says who did it.
 */
export const takePhotoAway = (
  ctx: ActorCtx,
  { taskId, id }: { taskId: string; id: string },
): Promise<void> => photos(ctx).remove(taskId, id);

/** Whose photo somebody may look at. */
type Mine = (p: ShownPhoto, me: string) => boolean;
/** Of a clean they have, or one they took before somebody else got it. */
export const OF_MY_CLEAN: Mine = (p, me) => p.cleanerId === me || p.takenBy === me;
/** Of a problem they are to repair. */
export const OF_MY_REPAIR: Mine = (p, me) => p.repairerId === me;

/**
 * The picture itself. Somebody uploaded it: it is shown as what it is and never run as anything
 * else. Whoever has a right to their own work only sees what is `mine`.
 */
export async function showPhoto(
  ctx: ActorCtx,
  id: string,
  { mine, broken = false }: { mine?: Mine; /** Only of a problem. */ broken?: boolean } = {},
): Promise<Response> {
  const p = await photos(ctx).find(id);
  if (!p || (broken && !p.issueId) || (ctx.rowFilter && !mine?.(p, ctx.userId))) throw notFound();
  return new Response(new Uint8Array(p.bytes), {
    headers: {
      "content-type": "image/jpeg",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      // one photo never changes, and nobody else's browser is told to keep it
      "cache-control": "private, max-age=86400, immutable",
    },
  });
}
