import { z } from "zod";

/**
 * A number in a request: a JSON number, or its figures in an address or a form. One that nobody gave
 * stays nothing, and is refused or takes its default. `z.coerce` reads null and "" as 0, and a 0
 * nobody meant sells a night for nothing.
 */
export const given = (rule: z.ZodNumber) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v), rule);
