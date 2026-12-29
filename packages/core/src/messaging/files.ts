/** The pictures every browser shows by itself. Anything else is handed over as a download (MSG-30). */
export type PictureType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

const TEXT = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCodePoint(...bytes.subarray(from, to));

/**
 * What a file is by its first bytes. Its name and its declared type come from whoever sent it, and
 * a page that calls itself a photo would run in the console of the person who opens it.
 */
export function pictureTypeOf(bytes: Uint8Array): PictureType | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && TEXT(bytes, 1, 8) === "PNG\r\n\u001a\n") return "image/png";
  if (["GIF87a", "GIF89a"].includes(TEXT(bytes, 0, 6))) return "image/gif";
  if (TEXT(bytes, 0, 4) === "RIFF" && TEXT(bytes, 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Whether a conversation shows a file as a picture, before anybody has read it. */
export const saysPicture = (contentType: string): boolean =>
  /^image\/(jpeg|png|gif|webp)$/i.test(contentType);
