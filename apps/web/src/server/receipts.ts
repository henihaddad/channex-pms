import type { NextRequest } from "next/server";
import { HttpProblem, notFound } from "./errors";

/** Enough for a scanned invoice of a few pages. */
export const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;

export interface Receipt {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** What a file is by how it begins, not by what it says it is: others will open it. */
export function receiptType(b: Uint8Array): string | null {
  const at = (from: number, text: string) =>
    [...text].every((c, i) => b[from + i] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && at(1, "PNG")) return "image/png";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(0, "%PDF-")) return "application/pdf";
  return null;
}

/** The file of an upload, `?name=<what it was called>`; refused before it is read when it is too large. */
export async function receiptOf(req: NextRequest): Promise<Receipt> {
  const large = () => new HttpProblem(413, "too_large", "A receipt may have up to 8 MB");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_RECEIPT_BYTES) throw large();
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_RECEIPT_BYTES) throw large();
  const type = receiptType(bytes);
  if (!type) throw new HttpProblem(422, "not_a_receipt", "A receipt is a photo or a PDF");
  const name = req.nextUrl.searchParams.get("name")?.trim().slice(0, 120);
  return { name: name || "receipt", type, bytes };
}

/** Shown as the picture or the PDF it is, and never run as anything else. */
export function receiptResponse(file: Receipt | null): Response {
  if (!file) throw notFound();
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.type,
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "x-content-type-options": "nosniff",
      // a browser's own PDF reader does not open inside a sandbox
      "content-security-policy":
        file.type === "application/pdf" ? "default-src 'none'" : "default-src 'none'; sandbox",
      "cache-control": "private, no-cache",
    },
  });
}
