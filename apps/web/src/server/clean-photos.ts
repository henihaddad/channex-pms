import type { NextRequest } from "next/server";
import { MAX_PHOTO_BYTES, type addCleanPhoto } from "@pms/jobs";
import { HttpProblem, notFound } from "./errors";

/** What a photo is of: the checklist item it proves, or nothing in particular. */
export const photoItem = (req: NextRequest): string | null =>
  req.nextUrl.searchParams.get("item")?.slice(0, 80) || null;

/** The bytes of an upload, refused before they are read when there are too many of them. */
export async function photoBody(req: NextRequest): Promise<Uint8Array> {
  const large = () => new HttpProblem(413, "too_large", "This photo is too large");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) throw large();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_PHOTO_BYTES) throw large();
  return bytes;
}

/** 201 with the id of the photo; 404 for a clean that is not theirs, 422 for a photo not wanted. */
export function photoKept(kept: Awaited<ReturnType<typeof addCleanPhoto>> | null): Response {
  if (!kept) throw notFound();
  if (!kept.ok) throw new HttpProblem(422, kept.code, "This photo was not kept");
  return Response.json({ id: kept.id }, { status: 201 });
}

/** Somebody uploaded this: it is shown as the picture it is, and never run as anything else. */
export const photoResponse = (bytes: Uint8Array): Response =>
  new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "image/jpeg",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=86400, immutable",
    },
  });
