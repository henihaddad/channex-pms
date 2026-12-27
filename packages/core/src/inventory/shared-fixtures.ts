import { NO_BOOKING_RULES, openNights, type RoomUse } from "./booking-rules.js";
import { sharedNights, type RoomTypePart, type SharedNight } from "./shared.js";

/** For the tests: a type, how many of it there are and how many of those are in use. */
export interface CountedType {
  id: string;
  count: number;
  used: number;
}

const TONIGHT = "2027-06-01";
const night = { from: TONIGHT, to: "2027-06-02", unitId: null };

/** For the tests: one night of every type, from how many of each are in use. */
export function oneNight(
  types: readonly CountedType[],
  parts: readonly RoomTypePart[],
): Map<string, Pick<SharedNight, "available" | "taken" | "overbookedBy">> {
  const use = new Map<string, RoomUse>(
    types.map((t) => [
      t.id,
      {
        rooms: t.count,
        outOfOrder: 0,
        blocks: Array.from({ length: Math.floor(t.used / 2) }, () => night),
        stays: Array.from({ length: Math.ceil(t.used / 2) }, () => ({
          nights: [TONIGHT],
          unitId: null,
        })),
      },
    ]),
  );
  const open = openNights(NO_BOOKING_RULES, { today: TONIGHT, hour: 0 });
  return new Map(
    types.map((t) => {
      const [n] = sharedNights({
        id: t.id,
        use,
        parts,
        rules: NO_BOOKING_RULES,
        open,
        from: TONIGHT,
        to: TONIGHT,
      });
      return [t.id, { available: n!.available, taken: n!.taken, overbookedBy: n!.overbookedBy }];
    }),
  );
}
