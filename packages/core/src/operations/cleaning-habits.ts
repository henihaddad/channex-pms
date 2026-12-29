import { Id } from "../shared/id.js";
import { byText } from "../shared/order.js";
import type { GuestsThere } from "./repairs.js";

/**
 * How a place is cleaned (spec 08 OPS-13): how long the whole of it takes, how often guests of a
 * long stay get a clean in between, and by whom. Said once for all places, and again where one differs.
 */
export interface CleaningHabits {
  /** Minutes for the whole place after a stay. */
  minutes: number;
  /** A clean during a stay every so many nights; 0 for none. */
  every: number;
  /** Who cleans there regularly: new cleans are theirs by themselves (CLN-2); null for nobody. */
  who: string | null;
}

/** What holds until somebody says otherwise. */
export const USUAL_CLEANING: Readonly<CleaningHabits> = { minutes: 120, every: 0, who: null };

const LIMITS = { minutes: [15, 720], every: [0, 60] } as const;

/** What was said, field by field: whatever is missing or makes no sense is left out. */
export function parseCleaningHabits(raw: unknown): Partial<CleaningHabits> {
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const said: Partial<CleaningHabits> = {};
  for (const key of ["minutes", "every"] as const) {
    const v = o[key];
    const [min, max] = LIMITS[key];
    if (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max) said[key] = v;
  }
  // nobody is something to say as well: the others have somebody, this place has not
  if (o["who"] === null || Id.is(o["who"])) said.who = o["who"];
  return said;
}

/** What whoever cleans a place does: somebody else inspects it, and linen is only brought. */
export const isClean = (t: { type: string }): boolean =>
  t.type !== "inspection" && t.type !== "linen";

/** The habits of a place: its own where it has some, those of all places otherwise. */
export const cleaningHabits = (all: unknown, place: unknown = {}): CleaningHabits => ({
  ...USUAL_CLEANING,
  ...parseCleaningHabits(all),
  ...parseCleaningHabits(place),
});

const toFive = (n: number): number => Math.max(15, Math.round(n / 5) * 5);

/** How long a clean of a kind takes where the whole place takes `whole` minutes. */
export function cleanMinutes(type: string, whole: number = USUAL_CLEANING.minutes): number {
  switch (type) {
    case "mid_stay":
      return toFive(whole / 2);
    case "deep":
      return whole * 2;
    case "inspection":
      return 30;
    case "linen":
      return 20;
    default:
      return whole;
  }
}

/** The middle of the day, when nobody leaves or comes. */
const MIDDAY = { from: "11:00", to: "16:00" };
const EVENING = "20:00";
/** A cleaner is gone this long before a guest may come. */
const BEFORE_ARRIVAL_MINUTES = 30;

const earlier = (hhmm: string, by: number): string => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const at = Math.max(0, h * 60 + m - by);
  return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
};

/**
 * The hours a clean added by hand gets until somebody says otherwise (OPS-12): after whoever leaves
 * that day, before whoever comes, in the middle of the day otherwise.
 */
export function cleanWindow(
  stays: readonly GuestsThere[],
  date: string,
): { from: string; to: string } {
  const out = stays
    .filter((s) => s.departureDate === date)
    .map((s) => s.checkOut)
    .sort(byText)
    .at(-1);
  const next = stays
    .filter((s) => s.arrivalDate === date)
    .map((s) => s.checkIn)
    .sort(byText)[0];
  const from = out ?? (next !== undefined && next <= "12:00" ? "08:00" : MIDDAY.from);
  const ends = [
    next === undefined ? MIDDAY.to : earlier(next, BEFORE_ARRIVAL_MINUTES),
    next ?? EVENING,
    EVENING,
  ];
  return { from, to: ends.find((to) => to > from) ?? "23:00" };
}
