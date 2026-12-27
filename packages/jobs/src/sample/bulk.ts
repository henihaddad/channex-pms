/** A year of rows in a few statements, not thousands. */
export async function chunked<T>(
  rows: T[],
  size: number,
  write: (part: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size));
}
