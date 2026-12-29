import { pictureTypeOf, ProviderError, saysPicture, type RemoteFile } from "@pms/core";
import type { MessageFile } from "@pms/db";
import type { SentFile } from "@/components/sent-files";
import { container } from "./container";
import { HttpProblem, notFound } from "./errors";
import { messaging } from "./inbox";
import type { ActorCtx, Later } from "./with-permission";

/** Seen once, a file does not change; an hour later we look whether it is still there to be read. */
const KEEP = "private, max-age=3600";

/** Files of a message as a page shows them: a picture, or a download. */
export const sentFiles = (files: readonly MessageFile[]): SentFile[] =>
  files.map((f) => ({ id: f.id, name: f.filename, photo: saysPicture(f.contentType) }));

/**
 * A file of a conversation (MSG-30), asked from the channel manager when somebody looks at it: we
 * keep no copy, so nothing is left to forget when the guest is.
 */
export async function messageFile(
  ctx: ActorCtx,
  id: string,
  seen: string | null,
): Promise<Response | Later<Response>> {
  const file = await (await messaging(ctx)).file(id);
  if (!file) throw notFound();
  const etag = `"${id}"`;
  if (seen === etag)
    return new Response(null, { status: 304, headers: { etag, "cache-control": KEEP } });
  const { provider } = await container();
  return async () => {
    const remote = await provider
      .downloadAttachment(
        { id: file.providerRef },
        { dedupeKey: `attachments.read:${id}`, requestId: ctx.requestId },
      )
      .catch((e: unknown) => {
        throw e instanceof ProviderError ? notHandedOver(e) : e;
      });
    return answer(remote, file.filename, etag);
  };
}

const notHandedOver = (e: ProviderError): HttpProblem =>
  e.kind === "validation"
    ? new HttpProblem(404, "file_gone", "The channel no longer has this file")
    : new HttpProblem(502, "file_unavailable", "The channel did not hand over the file");

/** A name in a header (RFC 5987): whatever alphabet it is written in. */
const inHeader = (name: string): string =>
  encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** A picture to look at, anything else to download. Nothing a guest sent runs as part of this site. */
function answer(file: RemoteFile, name: string, etag: string): Response {
  const picture = pictureTypeOf(file.bytes);
  return new Response(Buffer.from(file.bytes), {
    headers: {
      "content-type": picture ?? "application/octet-stream",
      "content-disposition": `${picture ? "inline" : "attachment"}; filename*=UTF-8''${inHeader(name || "file")}`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": KEEP,
      etag,
    },
  });
}
