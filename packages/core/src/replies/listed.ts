import { amenityKey, type AmenityKey } from "../properties/amenities.js";
import type { Thing } from "../triage/things.js";

/**
 * A place brought over from Airbnb says what it has long before anybody writes a guide. That is
 * enough for "is there a hairdryer?", and for nothing that asks more: where it is, what it costs
 * or how it works is not in a list (spec 09 §9.2b).
 */
const LISTED = {
  towels: ["towels"],
  sheets: ["linens"],
  hairdryer: ["hair_dryer"],
  iron: ["iron"],
  dishwasher: ["dishwasher"],
  washing_machine: ["washing_machine"],
  dryer: ["dryer"],
  coffee: ["coffee_machine"],
  kettle: ["kettle"],
  oven: ["oven"],
  microwave: ["microwave"],
  fridge: ["fridge"],
  kitchen: ["kitchen", "kitchenette"],
  air_conditioning: ["air_conditioning"],
  fan: ["fan"],
  fireplace: ["fireplace"],
  tv: ["tv"],
  workspace: ["workspace"],
  crib: ["cot"],
  high_chair: ["high_chair"],
  pool: ["pool"],
  hot_tub: ["hot_tub", "sauna"],
  gym: ["gym"],
  lift: ["lift"],
  balcony: ["balcony", "terrace"],
  garden: ["garden"],
  barbecue: ["barbecue"],
  car_charging: ["ev_charger"],
} as const satisfies Partial<Record<Thing, readonly AmenityKey[]>>;

type Listed = keyof typeof LISTED;
/** What a listing can say yes to, by the name the amenities have. */
export type Has = (typeof LISTED)[Listed][number] | "wifi" | "parking" | "heating";

export const HAS: readonly Has[] = [
  ...new Set<Has>([...Object.values(LISTED).flat(), "wifi", "parking", "heating"]),
];

const listedAs = (thing: Thing): readonly Has[] => (thing in LISTED ? LISTED[thing as Listed] : []);

/** Airbnb's "Essentials" are towels and bed linen, with soap and paper. */
const says = (raw: string, key: AmenityKey): boolean =>
  amenityKey(raw) === key || (key === "linens" && /^\s*essentials\s*$/iu.test(raw));

/** Whether the listing names one of these. */
export function lists(amenities: readonly string[], ...keys: readonly AmenityKey[]): boolean {
  return amenities.some((a) => keys.some((k) => says(a, k)));
}

/** Which of the things a guest asks about the listing has, and which it says nothing about. */
export function listed(
  amenities: readonly string[],
  things: readonly Thing[],
): { has: Has[]; missing: Thing[] } {
  const has: Has[] = [];
  const missing: Thing[] = [];
  for (const thing of things) {
    const here = listedAs(thing).filter((k) => lists(amenities, k));
    if (here.length === 0) missing.push(thing);
    has.push(...here);
  }
  return { has: [...new Set(has)], missing };
}
