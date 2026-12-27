/** Take back what an Apply just did, property by property (BULK-2). True when all of it came back. */
export async function undoPrices(
  undo: ReadonlyArray<{ id: string; propertyId: string }>,
): Promise<boolean> {
  const done = await Promise.all(
    undo.map((u) =>
      fetch(`/api/v1/ari/bulk/${u.id}/undo?propertyId=${encodeURIComponent(u.propertyId)}`, {
        method: "POST",
      })
        .then((r) => r.ok)
        .catch(() => false),
    ),
  );
  return done.every(Boolean);
}
