/**
 * The people, places and conversations of the showcase portfolio. Everything here is
 * invented: no real guest, owner or address. Kept apart from the seeding code so the copy
 * can be edited without reading SQL.
 */
import type { CleanerLanguage } from "@pms/core";

export interface ShowcaseProperty {
  key: string;
  title: string;
  kind: "single_unit" | "multi_unit";
  city: string;
  street: string;
  postcode: string;
  lat: string;
  lng: string;
  description: string;
  attributes: string[];
  /** Base nightly price, minor units, before season and weekday. */
  baseMinor: number;
  /** Extra on Friday and Saturday nights, minor units. */
  weekendMinor: number;
  minStay: number;
  /** How busy the calendar is, 0–1. */
  demand: number;
  channels: Array<"AirBNB" | "BookingCom" | "Expedia" | "direct">;
  roomTypes: Array<{
    title: string;
    count: number;
    adults: number;
    children: number;
    /** Multiplies the property's base price. */
    priceFactor: number;
  }>;
  scene: "city" | "coast" | "forest" | "cliff";
  guide: "full" | "partial" | "none";
  /** The listing that is sold as a whole and has these rooms in it (spec 06 §6.7b). */
  partOf?: string;
}

export const SHOWCASE_PROPERTIES: readonly ShowcaseProperty[] = [
  {
    key: "alfama",
    title: "Alfama Terrace",
    kind: "single_unit",
    city: "Lisbon",
    street: "Beco do Miradouro 12",
    postcode: "1100-001",
    lat: "38.7120",
    lng: "-9.1290",
    description: "A one-bedroom flat with a terrace over the old town rooftops.",
    attributes: ["terrace", "wifi", "air_conditioning"],
    baseMinor: 13500,
    weekendMinor: 2000,
    minStay: 2,
    demand: 0.86,
    channels: ["AirBNB", "BookingCom", "direct"],
    roomTypes: [{ title: "Whole flat", count: 1, adults: 3, children: 1, priceFactor: 1 }],
    scene: "city",
    guide: "full",
  },
  {
    key: "chiado",
    title: "Chiado Loft",
    kind: "single_unit",
    city: "Lisbon",
    street: "Rua das Flores 41",
    postcode: "1200-002",
    lat: "38.7100",
    lng: "-9.1420",
    description: "A bright loft for two between the theatres and the river.",
    attributes: ["wifi", "lift", "workspace"],
    baseMinor: 12000,
    weekendMinor: 1800,
    minStay: 2,
    demand: 0.82,
    channels: ["AirBNB", "BookingCom", "direct"],
    roomTypes: [{ title: "Whole loft", count: 1, adults: 2, children: 1, priceFactor: 1 }],
    scene: "city",
    guide: "full",
  },
  {
    key: "principe",
    title: "Garden Flat Príncipe Real",
    kind: "single_unit",
    city: "Lisbon",
    street: "Rua do Jardim 8",
    postcode: "1250-003",
    lat: "38.7160",
    lng: "-9.1490",
    description: "Two bedrooms and a private garden in the quietest street of the quarter.",
    attributes: ["garden", "wifi", "pets_allowed"],
    baseMinor: 15500,
    weekendMinor: 2500,
    minStay: 2,
    demand: 0.72,
    channels: ["AirBNB", "BookingCom"],
    roomTypes: [{ title: "Whole flat", count: 1, adults: 4, children: 1, priceFactor: 1 }],
    scene: "city",
    guide: "partial",
  },
  {
    key: "cascais",
    title: "Cascais Beach House",
    kind: "single_unit",
    city: "Cascais",
    street: "Avenida do Mar 5",
    postcode: "2750-004",
    lat: "38.6970",
    lng: "-9.4210",
    description: "Four bedrooms, a pool and the beach at the end of the road.",
    attributes: ["pool", "beach", "parking", "wifi"],
    baseMinor: 32000,
    weekendMinor: 6000,
    minStay: 3,
    demand: 0.7,
    channels: ["AirBNB", "Expedia", "direct"],
    roomTypes: [{ title: "Whole house", count: 1, adults: 8, children: 2, priceFactor: 1 }],
    scene: "coast",
    guide: "full",
  },
  {
    key: "sintra",
    title: "Sintra Forest Cottage",
    kind: "single_unit",
    city: "Sintra",
    street: "Caminho da Serra 3",
    postcode: "2710-005",
    lat: "38.7920",
    lng: "-9.3900",
    description: "A stone cottage with a fireplace, ten minutes from the palaces.",
    attributes: ["fireplace", "garden", "parking", "pets_allowed"],
    baseMinor: 16500,
    weekendMinor: 3500,
    minStay: 2,
    demand: 0.58,
    channels: ["AirBNB", "BookingCom", "direct"],
    roomTypes: [{ title: "Whole cottage", count: 1, adults: 5, children: 1, priceFactor: 1 }],
    scene: "forest",
    guide: "partial",
  },
  {
    key: "lagos",
    title: "Lagos Cliff Villa",
    kind: "single_unit",
    city: "Lagos",
    street: "Estrada da Falésia 21",
    postcode: "8600-006",
    lat: "37.0890",
    lng: "-8.6690",
    description: "Five bedrooms on the cliff, a heated pool and a path to the cove.",
    attributes: ["pool", "sea_view", "parking", "air_conditioning"],
    baseMinor: 48000,
    weekendMinor: 7000,
    minStay: 4,
    demand: 0.62,
    channels: ["AirBNB", "BookingCom", "Expedia", "direct"],
    roomTypes: [{ title: "Whole villa", count: 1, adults: 10, children: 2, priceFactor: 1 }],
    scene: "cliff",
    guide: "full",
  },
  {
    key: "lagos_ground",
    title: "Cliff Villa, Ground Floor",
    kind: "single_unit",
    city: "Lagos",
    street: "Estrada da Falésia 21, ground floor",
    postcode: "8600-006",
    lat: "37.0890",
    lng: "-8.6690",
    description: "Two bedrooms of the villa with a kitchen of their own, a step from the pool.",
    attributes: ["pool", "parking", "air_conditioning"],
    baseMinor: 21000,
    weekendMinor: 3000,
    minStay: 3,
    demand: 0.3,
    channels: ["AirBNB", "direct"],
    roomTypes: [{ title: "Ground floor", count: 1, adults: 4, children: 1, priceFactor: 1 }],
    scene: "cliff",
    guide: "partial",
    partOf: "lagos",
  },
  {
    key: "lagos_upper",
    title: "Cliff Villa, Upper Floor",
    kind: "single_unit",
    city: "Lagos",
    street: "Estrada da Falésia 21, upper floor",
    postcode: "8600-006",
    lat: "37.0890",
    lng: "-8.6690",
    description: "Three bedrooms and the terrace of the villa, with the sea in every window.",
    attributes: ["sea_view", "pool", "parking", "air_conditioning"],
    baseMinor: 29000,
    weekendMinor: 4500,
    minStay: 3,
    demand: 0.25,
    channels: ["AirBNB", "direct"],
    roomTypes: [{ title: "Upper floor", count: 1, adults: 6, children: 1, priceFactor: 1 }],
    scene: "cliff",
    guide: "partial",
    partOf: "lagos",
  },
  {
    key: "baixa",
    title: "Baixa Rooms",
    kind: "multi_unit",
    city: "Lisbon",
    street: "Rua dos Correeiros 90",
    postcode: "1100-007",
    lat: "38.7110",
    lng: "-9.1370",
    description: "Eight guest rooms above a bakery, with breakfast until eleven.",
    attributes: ["wifi", "breakfast", "lift", "air_conditioning"],
    baseMinor: 8800,
    weekendMinor: 1500,
    minStay: 1,
    demand: 0.78,
    channels: ["BookingCom", "AirBNB", "Expedia", "direct"],
    roomTypes: [
      { title: "Double Room", count: 6, adults: 2, children: 0, priceFactor: 1 },
      { title: "Family Room", count: 2, adults: 3, children: 1, priceFactor: 1.45 },
    ],
    scene: "city",
    guide: "full",
  },
  {
    key: "ericeira",
    title: "Ericeira Surf Studio",
    kind: "single_unit",
    city: "Ericeira",
    street: "Rua dos Pescadores 17",
    postcode: "2655-008",
    lat: "38.9630",
    lng: "-9.4150",
    description: "A studio with board storage, two minutes from the first wave.",
    attributes: ["surf", "wifi", "beach"],
    baseMinor: 9200,
    weekendMinor: 1600,
    minStay: 2,
    demand: 0.5,
    channels: ["AirBNB"],
    roomTypes: [{ title: "Whole studio", count: 1, adults: 2, children: 0, priceFactor: 1 }],
    scene: "coast",
    guide: "none",
  },
];

export interface ShowcaseGuest {
  name: string;
  surname: string;
  country: string;
  language: string;
}

export const SHOWCASE_GUESTS: readonly ShowcaseGuest[] = [
  { name: "Sophie", surname: "Laurent", country: "FR", language: "fr" },
  { name: "Mateus", surname: "Azevedo", country: "BR", language: "pt" },
  { name: "Hannah", surname: "Becker", country: "DE", language: "de" },
  { name: "Oliver", surname: "Whitcombe", country: "GB", language: "en" },
  { name: "Giulia", surname: "Marchetti", country: "IT", language: "it" },
  { name: "Lars", surname: "Nygaard", country: "NO", language: "no" },
  { name: "Emma", surname: "Vandenberg", country: "NL", language: "nl" },
  { name: "Tomás", surname: "Iglesias", country: "ES", language: "es" },
  { name: "Aisha", surname: "Rahmani", country: "MA", language: "ar" },
  { name: "Noah", surname: "Calloway", country: "US", language: "en" },
  { name: "Camille", surname: "Rousseau", country: "FR", language: "fr" },
  { name: "Felix", surname: "Baumgartner", country: "AT", language: "de" },
  { name: "Ingrid", surname: "Solheim", country: "NO", language: "no" },
  { name: "Lucas", surname: "Ferrand", country: "FR", language: "fr" },
  { name: "Priya", surname: "Narayanan", country: "IN", language: "en" },
  { name: "Daniel", surname: "Okafor", country: "GB", language: "en" },
  { name: "Marta", surname: "Kowalczyk", country: "PL", language: "pl" },
  { name: "Elena", surname: "Popescu", country: "RO", language: "ro" },
  { name: "Jonas", surname: "Lindqvist", country: "SE", language: "sv" },
  { name: "Chloé", surname: "Garnier", country: "FR", language: "fr" },
  { name: "Ethan", surname: "Brightwell", country: "US", language: "en" },
  { name: "Yuki", surname: "Tanabe", country: "JP", language: "ja" },
  { name: "Karim", surname: "Benslimane", country: "TN", language: "fr" },
  { name: "Isabel", surname: "Navarro", country: "ES", language: "es" },
  { name: "Greta", surname: "Hoffmann", country: "DE", language: "de" },
  { name: "Liam", surname: "Donovan", country: "IE", language: "en" },
  { name: "Beatrice", surname: "Colombo", country: "IT", language: "it" },
  { name: "Sven", surname: "Jorgensen", country: "DK", language: "da" },
  { name: "Amelia", surname: "Thornbury", country: "GB", language: "en" },
  { name: "Rafael", surname: "Monteiro", country: "BR", language: "pt" },
  { name: "Anouk", surname: "De Smet", country: "BE", language: "nl" },
  { name: "Pavel", surname: "Dvorsky", country: "CZ", language: "cs" },
  { name: "Leila", surname: "Haddouche", country: "DZ", language: "fr" },
  { name: "Grace", surname: "Ellington", country: "US", language: "en" },
  { name: "Hugo", surname: "Marchand", country: "FR", language: "fr" },
  { name: "Freya", surname: "Magnusson", country: "IS", language: "en" },
];

/** More family names per language, so a year of bookings is not the same 36 people. */
const SURNAMES: Readonly<Record<string, readonly string[]>> = {
  en: ["Ashworth", "Penrose", "Kendrick", "Hollis", "Wainwright", "Mercer", "Fairchild", "Lowry"],
  fr: ["Delacourt", "Perrin", "Vasseur", "Chevalier", "Lemaire", "Besson", "Tessier", "Aubert"],
  de: ["Brandt", "Vogel", "Kessler", "Reinhardt", "Winkler", "Sommer", "Lorenz", "Arnold"],
  es: ["Cabrera", "Serrano", "Molina", "Fuentes", "Herrero", "Ibarra", "Pastor", "Vidal"],
  pt: ["Figueiredo", "Tavares", "Brandão", "Quintela", "Sequeira", "Valente", "Moura", "Pacheco"],
  it: ["Ferraro", "Bellini", "Santoro", "Galli", "Moretti", "Fontana", "Rinaldi", "Leone"],
  nl: ["Hendriks", "Verbeek", "Kuiper", "Maes", "Dekker", "Willems", "Peeters", "Smits"],
  no: ["Haugen", "Bakken", "Strand", "Lunde", "Myhre", "Dahl", "Berge", "Moen"],
};

/** How many different guests `showcaseGuest` can make. */
export const SHOWCASE_GUEST_COUNT = SHOWCASE_GUESTS.length * 9;

/** The n-th guest: the named ones first, then the same first names with other family names. */
export function showcaseGuest(n: number): ShowcaseGuest {
  const guest = SHOWCASE_GUESTS[n % SHOWCASE_GUESTS.length]!;
  const round = Math.floor(n / SHOWCASE_GUESTS.length);
  const pool = SURNAMES[guest.language] ?? SURNAMES.en!;
  return round === 0 ? guest : { ...guest, surname: pool[(round - 1) % pool.length]! };
}

/**
 * Conversations by the stay they belong to. `minutesAgo` counts back from the seed's now, so
 * the inbox always looks like this morning's.
 */
export interface ShowcaseThread {
  stay: "in_house" | "arriving" | "upcoming" | "departed";
  messages: Array<{
    from: "guest" | "host";
    minutesAgo: number;
    text: string;
  }>;
}

export const SHOWCASE_THREADS: readonly ShowcaseThread[] = [
  {
    stay: "in_house",
    messages: [
      {
        from: "guest",
        minutesAgo: 14,
        text: "Hi! There is water leaking under the kitchen sink and the cupboard is getting wet. Could someone come and look today?",
      },
    ],
  },
  {
    stay: "in_house",
    messages: [
      { from: "guest", minutesAgo: 190, text: "Hello, what is the wifi password please?" },
      {
        from: "host",
        minutesAgo: 178,
        text: "Hi! The network and password are on the card by the front door and in your guest guide.",
      },
      {
        from: "guest",
        minutesAgo: 52,
        text: "Thank you. We love the flat! Is it possible to check out a bit later tomorrow, maybe 13:00?",
      },
    ],
  },
  {
    stay: "arriving",
    messages: [
      {
        from: "guest",
        minutesAgo: 35,
        text: "Bonjour, notre vol arrive à 9h demain. Est-il possible d'arriver plus tôt dans l'appartement ?",
      },
    ],
  },
  {
    stay: "arriving",
    messages: [
      {
        from: "guest",
        minutesAgo: 75,
        text: "Hello, we are coming by car. Where can we park, and is it free?",
      },
    ],
  },
  {
    stay: "upcoming",
    messages: [
      {
        from: "guest",
        minutesAgo: 300,
        text: "Hi, we are travelling with a baby. Do you have a cot and a high chair?",
      },
      {
        from: "host",
        minutesAgo: 280,
        text: "Hi! Yes, we will put a travel cot and a high chair in the bedroom for you.",
      },
      { from: "guest", minutesAgo: 260, text: "Perfect, thank you so much!" },
    ],
  },
  {
    stay: "upcoming",
    messages: [
      {
        from: "guest",
        minutesAgo: 640,
        text: "Good evening, we may have to cancel because of a family emergency. Can we get a refund?",
      },
    ],
  },
  {
    stay: "upcoming",
    messages: [
      {
        from: "guest",
        minutesAgo: 1500,
        text: "Hallo, gibt es in der Nähe ein gutes Restaurant für den ersten Abend?",
      },
      {
        from: "host",
        minutesAgo: 1440,
        text: "Hallo! Zwei Straßen weiter ist eine kleine Taverne, die wir sehr mögen. Reservieren lohnt sich am Wochenende.",
      },
    ],
  },
  {
    stay: "departed",
    messages: [
      {
        from: "guest",
        minutesAgo: 420,
        text: "We just left, the keys are in the box. Wonderful stay, thank you for everything!",
      },
    ],
  },
  {
    stay: "departed",
    messages: [
      {
        from: "guest",
        minutesAgo: 2100,
        text: "I think I left a grey jacket in the wardrobe. Could you check please?",
      },
      {
        from: "host",
        minutesAgo: 2040,
        text: "We found it. Tell us an address and we will post it this week.",
      },
    ],
  },
];

export interface ShowcaseReview {
  rating: number;
  text: string;
}

export const SHOWCASE_REVIEWS: readonly ShowcaseReview[] = [
  {
    rating: 10,
    text: "Spotless flat, the terrace at sunset is something else. The host answered within minutes.",
  },
  {
    rating: 9,
    text: "Great location, everything within walking distance. The bed was very comfortable.",
  },
  {
    rating: 10,
    text: "The check-in was easy and the guide told us everything. We will come back.",
  },
  {
    rating: 8,
    text: "Lovely place and very clean. The street is a bit noisy at night, bring earplugs.",
  },
  {
    rating: 7,
    text: "Nice apartment but the wifi was slow in the bedroom and dropped twice a day.",
  },
  { rating: 10, text: "Perfect for our family. The kitchen has everything you need to cook." },
  { rating: 9, text: "Beautiful view, helpful host, good value for money." },
  {
    rating: 6,
    text: "The shower had almost no hot water in the morning and it was cold at night.",
  },
  { rating: 9, text: "Very clean and well equipped, close to restaurants and the tram." },
  { rating: 10, text: "Easy parking, quiet nights and the beach at the end of the road." },
  {
    rating: 8,
    text: "Good stay. The instructions to find the entrance were a little confusing.",
  },
  { rating: 9, text: "The host was kind and answered every question fast. Recommended." },
  { rating: 5, text: "The flat was not clean when we arrived and the neighbours were noisy." },
  { rating: 10, text: "Best host we have had. The late check-out made our last day easy." },
  { rating: 9, text: "Comfortable beds, great coffee machine, lovely neighbourhood." },
  { rating: 8, text: "Good location and good price. The wifi could be faster." },
];

export const SHOWCASE_GUIDE: Record<string, { body: string; fields?: Record<string, string> }> = {
  arrival: {
    body: "Take the blue door next to the bakery. Your code opens it, and the same code opens the flat on the second floor. Check-in starts at 15:00.",
  },
  parking: {
    body: "There is no private parking. The car park two streets away costs €14 a day and is open all night. Street parking is free on Sundays.",
  },
  wifi: {
    body: "The router is in the hall cupboard. Unplug it for ten seconds if the signal drops.",
    fields: { name: "CasaAtlantico", password: "bem-vindos-2026" },
  },
  house_rules: {
    body: "No parties, no smoking inside, and quiet after 22:00. Pets are welcome when you tell us first.",
  },
  amenities: {
    body: "The washing machine is in the bathroom, detergent is under the sink. The coffee machine takes the capsules in the blue tin.",
  },
  heating: {
    body: "The heating is the white remote by the sofa: press the sun, then the arrow. Hot water takes a minute to arrive.",
  },
  local_tips: {
    body: "For dinner, the small tavern on the corner is our favourite. The viewpoint above the stairs is best at sunset.",
  },
  departure: {
    body: "Check-out is at 11:00. Leave the towels in the bath, close the windows and pull the door shut. No key to return.",
  },
  emergency: {
    body: "For anything urgent in the house, call us at any hour. For police, fire or an ambulance, call 112.",
    fields: { phone: "+351 210 000 000" },
  },
};

export const SHOWCASE_TEAM = [
  { role: "property_manager", name: "Rui Tavares", email: "rui" },
  { role: "finance", name: "Ivone Prates", email: "ivone" },
  { role: "cleaner", name: "Dulce Amaral", email: "dulce" },
  { role: "cleaner", name: "Nuno Bastos", email: "nuno" },
  { role: "maintenance_tech", name: "Tiago Moura", email: "tiago" },
] as const;

/** Cleaners without an account: each works from a link, in their own language. */
export const SHOWCASE_CLEANERS: ReadonlyArray<{
  key: string;
  name: string;
  email: string | null;
  /** With the country code, digits only. */
  phone: string | null;
  language: CleanerLanguage;
}> = [
  {
    key: "rosa",
    name: "Rosa Almeida",
    email: "rosa@example.com",
    phone: "351910000901",
    language: "pt",
  },
  { key: "karim", name: "Karim Haddou", email: null, phone: "351910000902", language: "ar" },
];

/** Who cleans a home as a rule (a cleaner above, or somebody of the team), and how they get in. */
export const SHOWCASE_WAYS_IN: Readonly<Record<string, { by: string; access: string }>> = {
  alfama: {
    by: "dulce",
    access: "Blue door next to the bakery, second floor. The linen is in the hall cupboard.",
  },
  chiado: {
    by: "rosa",
    access: "The key box is behind the drainpipe, code 4410. Third floor, take the lift.",
  },
  principe: {
    by: "rosa",
    access: "Go through the garden gate, it is never locked. The spare key hangs in the shed.",
  },
  cascais: {
    by: "nuno",
    access: "The gate opens with the remote from the office. Cleaning things are in the garage.",
  },
  sintra: {
    by: "karim",
    access: "Park in front of the wall. The key is in the box by the well, code 2710.",
  },
  lagos: {
    by: "nuno",
    access: "Ring the caretaker, house 19. The pool room is locked with the small key.",
  },
  lagos_ground: { by: "nuno", access: "The door by the pool. The key is with the caretaker." },
  lagos_upper: { by: "nuno", access: "The outside stairs. The key is with the caretaker." },
  baixa: {
    by: "dulce",
    access: "Start on the first floor. The trolley is in the room next to the lift.",
  },
  ericeira: {
    by: "karim",
    access: "The key box is at the bicycle stand, code 1700. Sand goes out before the mop.",
  },
};

/** Where the guests of a country come from, for the forms of the online check-in. */
export const SHOWCASE_TOWNS: Readonly<Record<string, string>> = {
  AT: "Graz",
  BE: "Gent",
  BR: "Recife",
  CZ: "Brno",
  DE: "Bremen",
  DK: "Aarhus",
  DZ: "Oran",
  ES: "Zaragoza",
  FR: "Nantes",
  GB: "Leeds",
  IE: "Galway",
  IN: "Pune",
  IS: "Akureyri",
  IT: "Bologna",
  JP: "Sendai",
  MA: "Fes",
  NL: "Utrecht",
  NO: "Bergen",
  PL: "Lublin",
  RO: "Cluj-Napoca",
  SE: "Uppsala",
  TN: "Sfax",
  US: "Portland",
};
