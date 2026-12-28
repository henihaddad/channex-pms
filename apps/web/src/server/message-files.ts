import { pictureTypeOf, ProviderError, type RemoteFile } from "@pms/core";
import { HttpProblem, notFound } from "./errors";
import { messaging } from "./inbox";
import { orgProvider } from "./org-provider";
import { outside, type Outside } from "./outside";
import type { ActorCtx } from "./with-permission";

/** Seen once, a file does not change; an hour later we look whether it is still there to be read. */
const KEEP = "private, max-age=3600";

/**
 * A file of a conversation (MSG-7), asked from the channel manager when somebody looks at it: we
 * keep no copy, so nothing is left to forget when the guest is.
 */
export async function messageFile(
  ctx: ActorCtx,
  id: string,
  seen: string | null,
): Promise<Response | Outside<Response>> {
  const file = await (await messaging(ctx)).file(id);
  if (!file) throw notFound();
  const etag = `"${id}"`;
  if (seen === etag)
    return new Response(null, { status: 304, headers: { etag, "cache-control": KEEP } });
  const provider = await orgProvider(ctx);
  return outside(async () => {
    const remote = await provider
      .downloadAttachment(
        { id: file.providerRef },
        { dedupeKey: `attachments.read:${id}`, requestId: ctx.requestId },
      )
      .catch((e: unknown) => {
        throw e instanceof ProviderError ? notHandedOver(e) : e;
      });
    return answer(remote, file.filename, etag);
  });
}

const notHandedOver = (e: ProviderError): HttpProblem =>
  e.kind === "validation"
    ? new HttpProblem(404, "file_gone", "The channel no longer has this file")
    : new HttpProblem(502, "file_unavailable", "The channel did not hand over the file");

/** A picture to look at; anything else to download. Nothing a guest sent runs as part of this site. */
function answer(file: RemoteFile, name: string, etag: string): Response {
  const picture = pictureTypeOf(file.bytes);
  const called = encodeURIComponent(name || "file").replaceAll("'", "%27");
  return new Response(Buffer.from(file.bytes), {
    headers: {
      "content-type": picture ?? "application/octet-stream",
      "content-disposition": `${picture ? "inline" : "attachment"}; filename*=UTF-8''${called}`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": KEEP,
      etag,
    },
  });
}
