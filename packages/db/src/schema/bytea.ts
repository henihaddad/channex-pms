import { customType } from "drizzle-orm/pg-core";

/** A small file kept in the database itself: a photo of a clean, a receipt. */
export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (v) => Buffer.from(v),
});
