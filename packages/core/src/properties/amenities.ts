/**
 * What a place has, under one name each. Hosts type it, Airbnb sends codes, another system's
 * export has its own words: "Wi-Fi", "wireless_internet" and "wifi" are one thing to a guest,
 * who should read it in their own language and find it once among the filters.
 */
const SPELLINGS = {
  wifi: "wi fi|wifi|free wifi|internet|wireless internet|wlan|pocket wifi",
  kitchen: "kitchen|full kitchen|equipped kitchen|fully equipped kitchen|cooking basics",
  kitchenette: "kitchenette|kitchen corner",
  dishwasher: "dishwasher",
  washing_machine: "washing machine|washer|laundry",
  dryer: "dryer|tumble dryer|clothes dryer",
  fridge: "fridge|refrigerator|mini fridge",
  oven: "oven|stove|oven and hob",
  microwave: "microwave|microwave oven",
  coffee_machine: "coffee machine|coffee maker|espresso machine|nespresso",
  kettle: "kettle|electric kettle",
  air_conditioning: "air conditioning|air con|aircon|ac|a c|a/c|air conditioner",
  heating: "heating|central heating",
  fan: "fan|ceiling fan|fans",
  fireplace: "fireplace|indoor fireplace|wood stove",
  tv: "tv|television|smart tv|cable tv|cable",
  workspace:
    "desk|desk to work at|workspace|dedicated workspace|work desk|laptop friendly|laptop friendly workspace",
  iron: "iron|iron and board",
  hair_dryer: "hair dryer|hairdryer",
  linens: "linens|bed linens|bed linen|linen",
  towels: "towels|essentials",
  bathtub: "bathtub|bath|bath tub",
  hot_tub: "hot tub|jacuzzi|whirlpool",
  sauna: "sauna",
  pool: "pool|swimming pool|shared pool|private pool",
  gym: "gym|fitness room|fitness center|fitness centre",
  garden: "garden|backyard|garden or backyard|yard",
  terrace: "terrace|patio|roof terrace|rooftop terrace",
  balcony: "balcony|patio or balcony",
  barbecue: "barbecue|bbq|bbq grill|bbq area|grill",
  sea_view: "sea view|ocean view",
  river_view: "river view",
  lake_view: "lake view",
  mountain_view: "mountain view",
  city_view: "city view|city skyline view",
  garden_view: "garden view",
  beachfront: "beachfront|on the beach|waterfront|beach access",
  beach_nearby: "beach nearby|near the beach|close to the beach",
  ski_access: "ski in ski out|ski in/ski out|ski access|ski to the door",
  parking: "parking|free parking|free parking on premises|private parking|garage|paid parking",
  ev_charger: "ev charger|electric car charger|car charger|electric vehicle charger",
  lift: "lift|elevator",
  step_free: "step free|step free access|wheelchair accessible|accessible",
  cot: "cot|crib|baby cot|travel cot",
  high_chair: "high chair|highchair",
  pets_welcome: "pets welcome|pets allowed|pet friendly|allows pets|pets",
  breakfast: "breakfast|breakfast included",
  daily_cleaning: "daily cleaning|housekeeping",
  self_check_in: "self check in|self checkin|keypad|smart lock|lockbox",
  luggage: "luggage storage|luggage dropoff allowed|luggage drop off",
  smoke_alarm: "smoke alarm|smoke detector",
  first_aid: "first aid kit|first aid",
  bikes: "bikes|bicycles|bikes to borrow",
  surfboards: "surfboard storage|surfboards|surf boards|room for surfboards",
} as const;

export type AmenityKey = keyof typeof SPELLINGS;

export const AMENITIES = Object.keys(SPELLINGS) as AmenityKey[];

/** How a host looks through them when filling in a place. */
export const AMENITY_GROUPS = {
  comfort: ["wifi", "workspace", "tv", "air_conditioning", "heating", "fan", "fireplace"],
  kitchen: [
    "kitchen",
    "kitchenette",
    "fridge",
    "oven",
    "microwave",
    "dishwasher",
    "coffee_machine",
    "kettle",
  ],
  bathroom: ["linens", "towels", "hair_dryer", "bathtub", "washing_machine", "dryer", "iron"],
  outside: ["pool", "hot_tub", "sauna", "gym", "garden", "terrace", "balcony", "barbecue"],
  view: [
    "beachfront",
    "beach_nearby",
    "ski_access",
    "sea_view",
    "river_view",
    "lake_view",
    "mountain_view",
    "city_view",
    "garden_view",
  ],
  access: ["parking", "ev_charger", "lift", "step_free", "self_check_in", "luggage"],
  family: ["cot", "high_chair", "pets_welcome"],
  extras: ["breakfast", "daily_cleaning", "bikes", "surfboards", "smoke_alarm", "first_aid"],
} as const satisfies Record<string, readonly AmenityKey[]>;
export type AmenityGroup = keyof typeof AMENITY_GROUPS;

const plain = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[\s_\-–]+/g, " ")
    .trim();

const BY_SPELLING: ReadonlyMap<string, AmenityKey> = new Map(
  AMENITIES.flatMap((key) =>
    [plain(key), ...SPELLINGS[key].split("|")].map((said) => [said, key] as const),
  ),
);

/** The one name of an amenity, or null for something only this host has ("Record player"). */
export const amenityKey = (raw: string): AmenityKey | null => BY_SPELLING.get(plain(raw)) ?? null;

/** What two spellings of the same thing have in common: the key, else the words in small letters. */
export const amenityId = (raw: string): string => amenityKey(raw) ?? plain(raw);

/** A list with each thing once, in the order given, as first written. */
export function distinctAmenities(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  return raw.filter((a) => {
    const id = amenityId(a);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * What tells places apart, for a list of them side by side: the things some have and others do
 * not, the most common first. What every place has is no reason to pick one over another.
 */
export function tellingAmenities(places: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Map<string, { said: string; places: number }>();
  for (const list of places)
    for (const said of distinctAmenities(list)) {
      const id = amenityId(said);
      const at = seen.get(id);
      if (at) at.places++;
      else seen.set(id, { said, places: 1 });
    }
  return [...seen.values()]
    .filter((a) => a.places < places.length)
    .sort((a, b) => b.places - a.places || a.said.localeCompare(b.said))
    .map((a) => a.said);
}

/** What people choose a place for, the strongest first. */
const DRAWS: readonly AmenityKey[] = [
  "pool",
  "beachfront",
  "ski_access",
  "sea_view",
  "hot_tub",
  "sauna",
  "lake_view",
  "mountain_view",
  "garden",
  "terrace",
  "fireplace",
  "river_view",
  "beach_nearby",
  "balcony",
  "city_view",
  "garden_view",
  "barbecue",
  "breakfast",
  "daily_cleaning",
  "parking",
  "ev_charger",
  "pets_welcome",
  "workspace",
];

/**
 * The one thing to put on a place's card beside the others: what draws people there, among the
 * things that tell the places apart (`telling`, the most common first); else the rarest it has.
 */
export function drawOf(place: readonly string[], telling: readonly string[]): string | undefined {
  const own = new Set(place.map(amenityId));
  const apart = telling.filter((a) => own.has(amenityId(a)));
  for (const draw of DRAWS) {
    const said = apart.find((a) => amenityId(a) === draw);
    if (said !== undefined) return said;
  }
  return apart.at(-1);
}
