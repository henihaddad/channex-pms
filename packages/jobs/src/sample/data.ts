/**
 * What the sample portfolio is made of (spec 12 §12.3b): invented listings, guests and
 * conversations, written to look like a week in a small manager's life. Nobody here exists;
 * every address ends in `.example`, which can never receive mail (RFC 2606).
 */

export interface SampleListing {
  title: string;
  kind: "single_unit" | "multi_unit";
  city: string;
  country: string;
  address: string;
  zip: string;
  sleeps: number;
  bedrooms: number;
  bathrooms: number;
  /** A quiet weeknight, minor units. */
  baseMinor: number;
  cleaningMinor: number;
  description: string;
  amenities: string[];
  /** Colours of the cover drawing: sky, wall, roof, accent. */
  palette: [string, string, string, string];
  lat: string;
  lng: string;
  group: "Lisbon" | "Porto" | "Algarve" | "Évora";
  roomTypes?: Array<{
    title: string;
    units: string[];
    sleeps: number;
    baseMinor: number;
    /** All the others at once: whoever books it has the house to themselves (spec 06 §6.2a). */
    whole?: boolean;
  }>;
}

const COMMON = ["Wi-Fi", "Kitchen", "Washing machine", "Hair dryer", "Iron", "Heating"];

/** The clock on the wall of every sample property. */
export const SAMPLE_ZONE = "Europe/Lisbon";

export const SAMPLE_LISTINGS: readonly SampleListing[] = [
  {
    title: "Alfama Terrace",
    kind: "single_unit",
    city: "Lisbon",
    country: "PT",
    address: "Beco do Carneiro 8",
    zip: "1100-111",
    sleeps: 4,
    bedrooms: 2,
    bathrooms: 1,
    baseMinor: 12_800,
    cleaningMinor: 5_500,
    description:
      "Two bedrooms under the castle with a terrace over the river. Tiled kitchen, quiet lane, tram 28 at the corner.",
    amenities: [...COMMON, "Terrace", "River view", "Dishwasher"],
    palette: ["#bfe3f5", "#f3d9b1", "#c8553d", "#2f6690"],
    lat: "38.7118",
    lng: "-9.1290",
    group: "Lisbon",
  },
  {
    title: "Chiado Loft",
    kind: "single_unit",
    city: "Lisbon",
    country: "PT",
    address: "Rua do Duque 21",
    zip: "1200-159",
    sleeps: 2,
    bedrooms: 1,
    bathrooms: 1,
    baseMinor: 11_200,
    cleaningMinor: 4_500,
    description: "Open-plan loft on a stepped street between Chiado and Bairro Alto, for two.",
    amenities: [...COMMON, "Air conditioning", "Workspace", "Lift"],
    palette: ["#fde2c8", "#cfd8dc", "#5b6c7d", "#e07a5f"],
    lat: "38.7129",
    lng: "-9.1434",
    group: "Lisbon",
  },
  {
    title: "Graça Viewpoint",
    kind: "single_unit",
    city: "Lisbon",
    country: "PT",
    address: "Travessa das Mónicas 5",
    zip: "1170-275",
    sleeps: 3,
    bedrooms: 1,
    bathrooms: 1,
    baseMinor: 9_800,
    cleaningMinor: 4_500,
    description: "Third-floor flat next to the best sunset in the city.",
    amenities: [...COMMON, "Balcony", "Air conditioning"],
    palette: ["#ffd9c0", "#f7efe2", "#8d5b4c", "#3d5a80"],
    lat: "38.7163",
    lng: "-9.1318",
    group: "Lisbon",
  },
  {
    title: "Príncipe Real Garden Flat",
    kind: "single_unit",
    city: "Lisbon",
    country: "PT",
    address: "Rua da Palmeira 14",
    zip: "1200-313",
    sleeps: 5,
    bedrooms: 2,
    bathrooms: 2,
    baseMinor: 16_500,
    cleaningMinor: 7_000,
    description: "Ground-floor flat with its own garden and a lemon tree. Room for five.",
    amenities: [...COMMON, "Garden", "Dishwasher", "Air conditioning", "Cot"],
    palette: ["#d8f0e1", "#f1e4d0", "#588157", "#bc6c25"],
    lat: "38.7156",
    lng: "-9.1503",
    group: "Lisbon",
  },
  {
    title: "Belém Riverside",
    kind: "single_unit",
    city: "Lisbon",
    country: "PT",
    address: "Rua Vieira Portuense 40",
    zip: "1300-571",
    sleeps: 4,
    bedrooms: 2,
    bathrooms: 1,
    baseMinor: 13_400,
    cleaningMinor: 5_500,
    description: "A former captain's house facing the gardens, five minutes from the tower.",
    amenities: [...COMMON, "Free parking", "Dishwasher"],
    palette: ["#cde9f7", "#fbf3e4", "#d08c60", "#0077b6"],
    lat: "38.6966",
    lng: "-9.2030",
    group: "Lisbon",
  },
  {
    title: "Ribeira 14",
    kind: "single_unit",
    city: "Porto",
    country: "PT",
    address: "Rua da Fonte Taurina 14",
    zip: "4050-269",
    sleeps: 2,
    bedrooms: 1,
    bathrooms: 1,
    baseMinor: 9_600,
    cleaningMinor: 4_000,
    description: "Granite walls, tall windows and the Douro at the end of the street.",
    amenities: [...COMMON, "River view"],
    palette: ["#dcecf5", "#e9c46a", "#9a3b2e", "#264653"],
    lat: "41.1406",
    lng: "-8.6130",
    group: "Porto",
  },
  {
    title: "Cedofeita Studio",
    kind: "single_unit",
    city: "Porto",
    country: "PT",
    address: "Rua de Cedofeita 212",
    zip: "4050-174",
    sleeps: 2,
    bedrooms: 0,
    bathrooms: 1,
    baseMinor: 7_400,
    cleaningMinor: 3_500,
    description: "Bright studio in the gallery district with a proper desk and fast internet.",
    amenities: [...COMMON, "Workspace", "Self check-in"],
    palette: ["#efe6fb", "#f6f1eb", "#6d597a", "#e56b6f"],
    lat: "41.1530",
    lng: "-8.6190",
    group: "Porto",
  },
  {
    title: "Foz Beach House",
    kind: "single_unit",
    city: "Porto",
    country: "PT",
    address: "Rua do Passeio Alegre 88",
    zip: "4150-570",
    sleeps: 7,
    bedrooms: 3,
    bathrooms: 2,
    baseMinor: 21_000,
    cleaningMinor: 9_000,
    description: "Family house one street from the Atlantic, with a patio and a barbecue.",
    amenities: [...COMMON, "Patio", "Barbecue", "Free parking", "Dishwasher", "Cot", "High chair"],
    palette: ["#c7e8f3", "#ffffff", "#457b9d", "#f4a261"],
    lat: "41.1487",
    lng: "-8.6732",
    group: "Porto",
  },
  {
    title: "Lagos Villa Sol",
    kind: "single_unit",
    city: "Lagos",
    country: "PT",
    address: "Urbanização Porto de Mós 31",
    zip: "8600-315",
    sleeps: 8,
    bedrooms: 4,
    bathrooms: 3,
    baseMinor: 28_500,
    cleaningMinor: 14_000,
    description: "Four-bedroom villa with a heated pool, ten minutes on foot from Porto de Mós.",
    amenities: [
      ...COMMON,
      "Pool",
      "Barbecue",
      "Free parking",
      "Air conditioning",
      "Dishwasher",
      "Garden",
    ],
    palette: ["#aee1f9", "#fffdf7", "#e09f3e", "#00a6a6"],
    lat: "37.0880",
    lng: "-8.6910",
    group: "Algarve",
  },
  {
    title: "Tavira Old Town",
    kind: "single_unit",
    city: "Tavira",
    country: "PT",
    address: "Rua Dona Paio Peres Correia 6",
    zip: "8800-407",
    sleeps: 4,
    bedrooms: 2,
    bathrooms: 1,
    baseMinor: 11_800,
    cleaningMinor: 5_000,
    description: "A white house with a roof terrace between the castle and the river.",
    amenities: [...COMMON, "Roof terrace", "Air conditioning", "Bicycles"],
    palette: ["#d4effc", "#ffffff", "#b5651d", "#2a9d8f"],
    lat: "37.1260",
    lng: "-7.6506",
    group: "Algarve",
  },
  {
    title: "Casa do Largo Guesthouse",
    kind: "multi_unit",
    city: "Évora",
    country: "PT",
    address: "Largo da Misericórdia 3",
    zip: "7000-647",
    sleeps: 14,
    bedrooms: 7,
    bathrooms: 7,
    baseMinor: 8_200,
    cleaningMinor: 2_500,
    description:
      "Seven rooms around a courtyard inside the city walls, or the whole house for your party. Breakfast until eleven.",
    amenities: ["Wi-Fi", "Breakfast", "Courtyard", "Air conditioning", "Free parking"],
    palette: ["#fff1c9", "#fffaf0", "#e9b44c", "#1b998b"],
    lat: "38.5703",
    lng: "-7.9073",
    group: "Évora",
    roomTypes: [
      { title: "Double room", units: ["1", "2", "3", "4"], sleeps: 2, baseMinor: 8_200 },
      { title: "Twin room", units: ["5", "6"], sleeps: 2, baseMinor: 7_800 },
      { title: "Family suite", units: ["7"], sleeps: 4, baseMinor: 13_900 },
      { title: "The whole house", units: ["House"], sleeps: 14, baseMinor: 58_000, whole: true },
    ],
  },
];

export interface SampleGuest {
  name: string;
  surname: string;
  country: string;
  language: string;
}

export const SAMPLE_GUESTS: readonly SampleGuest[] = [
  { name: "Emma", surname: "Whitfield", country: "GB", language: "en" },
  { name: "Lukas", surname: "Brandt", country: "DE", language: "de" },
  { name: "Camille", surname: "Moreau", country: "FR", language: "fr" },
  { name: "Lucía", surname: "Navarro", country: "ES", language: "es" },
  { name: "Matteo", surname: "Ricci", country: "IT", language: "it" },
  { name: "Sanne", surname: "de Vries", country: "NL", language: "en" },
  { name: "Olivia", surname: "Bennett", country: "US", language: "en" },
  { name: "Rafael", surname: "Almeida", country: "BR", language: "pt" },
  { name: "Ingrid", surname: "Larsen", country: "NO", language: "en" },
  { name: "Youssef", surname: "Ben Salah", country: "TN", language: "fr" },
  { name: "Hannah", surname: "Keller", country: "CH", language: "de" },
  { name: "Tomasz", surname: "Wójcik", country: "PL", language: "en" },
  { name: "Aoife", surname: "Brennan", country: "IE", language: "en" },
  { name: "Noah", surname: "Lindqvist", country: "SE", language: "en" },
  { name: "Chloé", surname: "Lambert", country: "BE", language: "fr" },
  { name: "Daniel", surname: "Okafor", country: "GB", language: "en" },
  { name: "Sofía", surname: "Herrera", country: "ES", language: "es" },
  { name: "Giulia", surname: "Conti", country: "IT", language: "it" },
  { name: "Marcus", surname: "Hall", country: "US", language: "en" },
  { name: "Léa", surname: "Fontaine", country: "FR", language: "fr" },
  { name: "Jonas", surname: "Weber", country: "DE", language: "de" },
  { name: "Inês", surname: "Carvalho", country: "PT", language: "pt" },
  { name: "Amira", surname: "Haddad", country: "MA", language: "ar" },
  { name: "Pieter", surname: "Janssen", country: "NL", language: "en" },
  { name: "Charlotte", surname: "Dubois", country: "FR", language: "fr" },
  { name: "Ethan", surname: "Clarke", country: "CA", language: "en" },
  { name: "Katarzyna", surname: "Nowak", country: "PL", language: "en" },
  { name: "Oliver", surname: "Hughes", country: "GB", language: "en" },
  { name: "Freya", surname: "Nielsen", country: "DK", language: "en" },
  { name: "Antoine", surname: "Girard", country: "FR", language: "fr" },
  { name: "Mia", surname: "Schneider", country: "DE", language: "de" },
  { name: "Carlos", surname: "Ortega", country: "ES", language: "es" },
  { name: "Grace", surname: "Murphy", country: "IE", language: "en" },
  { name: "Leonardo", surname: "Greco", country: "IT", language: "it" },
  { name: "Beatriz", surname: "Souza", country: "BR", language: "pt" },
  { name: "Samuel", surname: "Reid", country: "GB", language: "en" },
  { name: "Elin", surname: "Bergström", country: "SE", language: "en" },
  { name: "Karim", surname: "Mansour", country: "TN", language: "ar" },
  { name: "Anna", surname: "Fischer", country: "AT", language: "de" },
  { name: "Jack", surname: "Turner", country: "AU", language: "en" },
];

/** A conversation: who speaks, how long ago (hours before now), and what they say. */
export interface SampleTurn {
  from: "guest" | "host";
  hoursAgo: number;
  body: string;
}
export interface SampleConversation {
  /** Which stay it hangs on. */
  stay: "in_house" | "arrives_soon" | "arrives_later" | "departed" | "inquiry";
  provider: "airbnb" | "booking_com" | "vrbo" | "direct";
  turns: SampleTurn[];
}

export const SAMPLE_CONVERSATIONS: readonly SampleConversation[] = [
  {
    stay: "arrives_soon",
    provider: "airbnb",
    turns: [
      {
        from: "guest",
        hoursAgo: 0.4,
        body: "Hi! Our flight lands at 9:40 in the morning. Is there any way we could check in early, or at least leave our bags somewhere?",
      },
    ],
  },
  {
    stay: "in_house",
    provider: "booking_com",
    turns: [
      { from: "guest", hoursAgo: 26, body: "We are in, the place is lovely. Thank you!" },
      { from: "host", hoursAgo: 25.5, body: "So glad to hear it. Enjoy the city!" },
      {
        from: "guest",
        hoursAgo: 1.3,
        body: "Sorry to bother you, the hot water stopped working this morning. Could someone take a look?",
      },
    ],
  },
  {
    stay: "arrives_soon",
    provider: "booking_com",
    turns: [
      {
        from: "guest",
        hoursAgo: 3.1,
        body: "Bonjour, est-ce qu'il y a une place de parking à proximité ? Nous arrivons en voiture.",
      },
    ],
  },
  {
    stay: "arrives_later",
    provider: "airbnb",
    turns: [
      {
        from: "guest",
        hoursAgo: 30,
        body: "Hello, we are travelling with a one-year-old. Do you have a cot and a high chair?",
      },
      {
        from: "host",
        hoursAgo: 28,
        body: "Hello! Yes, both are in the wardrobe in the second bedroom and are free to use.",
      },
      { from: "guest", hoursAgo: 27.5, body: "Perfect, thanks so much." },
    ],
  },
  {
    stay: "in_house",
    provider: "airbnb",
    turns: [
      {
        from: "guest",
        hoursAgo: 5,
        body: "Quick question: could we stay one more night if it is free? We are having such a good time.",
      },
    ],
  },
  {
    stay: "departed",
    provider: "airbnb",
    turns: [
      {
        from: "guest",
        hoursAgo: 20,
        body: "I think I left a grey jumper on the chair in the bedroom. Could you check?",
      },
      {
        from: "host",
        hoursAgo: 18,
        body: "We found it. Shall we post it to you, or keep it until your next visit?",
      },
    ],
  },
  {
    stay: "arrives_later",
    provider: "vrbo",
    turns: [
      {
        from: "guest",
        hoursAgo: 52,
        body: "Is the pool heated in the spring? And is there a gate for small children?",
      },
      {
        from: "host",
        hoursAgo: 50,
        body: "It is heated from March to November, and there is a fence with a latch around it.",
      },
    ],
  },
  {
    stay: "arrives_soon",
    provider: "direct",
    turns: [
      {
        from: "guest",
        hoursAgo: 7,
        body: "Olá! Qual é a palavra-passe do Wi-Fi? Preciso de trabalhar assim que chegar.",
      },
    ],
  },
  {
    stay: "inquiry",
    provider: "airbnb",
    turns: [
      {
        from: "guest",
        hoursAgo: 2,
        body: "Hi, is the flat suitable for someone who can't manage stairs?",
      },
    ],
  },
  {
    stay: "in_house",
    provider: "booking_com",
    turns: [
      {
        from: "guest",
        hoursAgo: 14,
        body: "Guten Abend, wo können wir den Müll entsorgen?",
      },
      {
        from: "host",
        hoursAgo: 13.6,
        body: "Guten Abend! Die Tonnen stehen rechts neben dem Eingang, Glas gegenüber.",
      },
    ],
  },
  {
    stay: "arrives_later",
    provider: "booking_com",
    turns: [
      {
        from: "guest",
        hoursAgo: 75,
        body: "Please confirm the total price includes the tourist tax.",
      },
      {
        from: "host",
        hoursAgo: 73,
        body: "The city tax is paid on arrival: €4 per adult and night, for up to seven nights.",
      },
      { from: "guest", hoursAgo: 72, body: "Clear, thank you." },
    ],
  },
];

export interface SampleReview {
  ota: "airbnb" | "booking_com" | "vrbo";
  rating: number;
  body: string;
  reply?: string;
}
export const SAMPLE_REVIEWS: readonly SampleReview[] = [
  {
    ota: "airbnb",
    rating: 10,
    body: "Exactly like the photos, spotless, and the terrace at sunset is unforgettable.",
  },
  {
    ota: "booking_com",
    rating: 9,
    body: "Great location and very easy self check-in. The bed was comfortable.",
    reply: "Thank you! We are glad the check-in was easy. Come back soon.",
  },
  {
    ota: "booking_com",
    rating: 6,
    body: "Nice flat but the bathroom had a leak and the street is noisy at night.",
  },
  {
    ota: "airbnb",
    rating: 10,
    body: "The host answered every message within minutes. We will be back.",
    reply: "It was a pleasure having you. The door is always open.",
  },
  {
    ota: "airbnb",
    rating: 8,
    body: "Lovely place. The Wi-Fi dropped a few times, otherwise perfect.",
  },
  {
    ota: "vrbo",
    rating: 10,
    body: "Perfect for our family. The children did not want to leave the pool.",
    reply: "That makes our day. See you next summer!",
  },
  {
    ota: "booking_com",
    rating: 8,
    body: "Clean, quiet and good value. Breakfast in the courtyard was a highlight.",
  },
  {
    ota: "airbnb",
    rating: 10,
    body: "Thoughtful touches everywhere: coffee, a map with tips, even umbrellas.",
  },
  {
    ota: "booking_com",
    rating: 7,
    body: "Good stay, but the heating took a long time to warm the rooms.",
  },
  {
    ota: "airbnb",
    rating: 9,
    body: "Beautiful neighbourhood and a great kitchen. Steep stairs, so pack light.",
    reply: "Good advice! We have added a line about the stairs to the listing.",
  },
];

export const SAMPLE_OWNERS: readonly {
  name: string;
  type: "individual" | "company";
  locale: string;
  listings: string[];
  rateBps: number;
}[] = [
  {
    name: "Margarida Teixeira",
    type: "individual",
    locale: "en",
    listings: ["Alfama Terrace", "Graça Viewpoint"],
    rateBps: 2_000,
  },
  {
    name: "Vento Norte Lda",
    type: "company",
    locale: "en",
    listings: ["Ribeira 14", "Foz Beach House"],
    rateBps: 2_200,
  },
  {
    name: "Paul & Denise Archer",
    type: "individual",
    locale: "en",
    listings: ["Lagos Villa Sol"],
    rateBps: 2_500,
  },
];

export const SAMPLE_ISSUES: readonly {
  listing: string;
  severity: string;
  category: string;
  description: string;
  state: string;
  vendor?: string;
  costMinor?: number;
  via: string;
}[] = [
  {
    listing: "Belém Riverside",
    severity: "high",
    category: "plumbing",
    description: "No hot water: the boiler shows error E9.",
    state: "open",
    via: "guest",
  },
  {
    listing: "Alfama Terrace",
    severity: "normal",
    category: "appliance",
    description: "Dishwasher leaves water at the bottom.",
    state: "assigned",
    vendor: "Lisbon Appliance Repair",
    via: "cleaner",
  },
  {
    listing: "Lagos Villa Sol",
    severity: "normal",
    category: "pool",
    description: "Pool light on the deep side is out.",
    state: "in_progress",
    vendor: "Algarve Pools",
    costMinor: 8_500,
    via: "staff",
  },
  {
    listing: "Chiado Loft",
    severity: "low",
    category: "furniture",
    description: "One bar stool wobbles.",
    state: "open",
    via: "cleaner",
  },
];

export const SAMPLE_EXPENSES: readonly {
  listing: string;
  daysAgo: number;
  category: "cleaning" | "consumables" | "maintenance" | "linen" | "other";
  vendor: string;
  description: string;
  amountMinor: number;
  approved: boolean;
}[] = [
  {
    listing: "Alfama Terrace",
    daysAgo: 34,
    category: "maintenance",
    vendor: "Lisbon Appliance Repair",
    description: "Washing machine: new door seal",
    amountMinor: 7_800,
    approved: true,
  },
  {
    listing: "Foz Beach House",
    daysAgo: 38,
    category: "linen",
    vendor: "Lavandaria Norte",
    description: "Linen hire, one month",
    amountMinor: 9_600,
    approved: true,
  },
  {
    listing: "Lagos Villa Sol",
    daysAgo: 12,
    category: "maintenance",
    vendor: "Algarve Pools",
    description: "Monthly pool service",
    amountMinor: 14_000,
    approved: false,
  },
  {
    listing: "Graça Viewpoint",
    daysAgo: 6,
    category: "consumables",
    vendor: "Continente",
    description: "Coffee, soap, bin bags",
    amountMinor: 3_260,
    approved: false,
  },
];

export const SAMPLE_CHECKLIST: readonly { key: string; label: string; requiresPhoto: boolean }[] = [
  { key: "beds_made", label: "Beds made with fresh linen", requiresPhoto: true },
  { key: "bathroom_cleaned", label: "Bathroom cleaned, towels out", requiresPhoto: true },
  { key: "kitchen_clean", label: "Kitchen clean, fridge empty", requiresPhoto: false },
  { key: "supplies", label: "Coffee, soap and paper topped up", requiresPhoto: false },
  { key: "bins_emptied", label: "Bins emptied", requiresPhoto: false },
  { key: "keys_in_lockbox", label: "Keys back in the lockbox", requiresPhoto: false },
];
