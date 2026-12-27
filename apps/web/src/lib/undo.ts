/** A recorded operation and the property it wrote to (CAL-4, BULK-2). */
export interface Undoable {
  id: string;
  propertyId: string;
}

/**
 * Take changes back, newest first. False as soon as one refuses: whoever asked has to say that
 * instead of "Undone", because those nights still are what they were.
 */
export async function undoOperations(done: readonly Undoable[]): Promise<boolean> {
  for (const o of [...done].reverse()) {
    const query = new URLSearchParams({ propertyId: o.propertyId });
    const res = await fetch(`/api/v1/ari/bulk/${o.id}/undo?${query.toString()}`, {
      method: "POST",
    }).catch(() => null);
    if (!res?.ok) return false;
  }
  return true;
}
