import { z } from "zod";
import { MOVEMENT_KINDS } from "@pms/jobs";

/**
 * What the address of the transactions page asks for, and the file made from it. An address that
 * was cut off or typed wrong shows the whole list, not an error.
 */
export const movementFilter = z.object({
  kind: z.enum(MOVEMENT_KINDS).nullish().catch(null),
  propertyId: z.uuid().nullish().catch(null),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .nullish()
    .catch(null),
});
