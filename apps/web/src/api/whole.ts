import { z } from "zod";

/**
 * A whole number in a request: a JSON number, or digits in a query string. Nothing given stays
 * nothing and is refused. `z.coerce` reads null and "" as 0, and a 0 nobody meant sells a night for
 * nothing, or waives a cancellation fee.
 */
export const whole = (rule: z.ZodNumber) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v), rule);
