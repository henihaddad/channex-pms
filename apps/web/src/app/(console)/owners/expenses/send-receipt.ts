import { shrinkPhoto } from "@/lib/shrink-photo";

/** The small print of an invoice stays readable. */
const LONG_SIDE = 2200;

/** Sends the paper behind an expense: a photo is made smaller first, a PDF goes as it is. */
export async function sendReceipt(
  expense: { id: string; propertyId: string },
  file: File,
): Promise<boolean> {
  const small = file.type.startsWith("image/") ? await shrinkPhoto(file, LONG_SIDE) : null;
  const name = small ? `${file.name.replace(/\.[^.]*$/, "")}.jpg` : file.name;
  const where = new URLSearchParams({ property: expense.propertyId, name });
  try {
    const url = `/api/v1/expenses/${expense.id}/receipt?${where.toString()}`;
    return (await fetch(url, { method: "PUT", body: small ?? file })).ok;
  } catch {
    return false; // no connection
  }
}
