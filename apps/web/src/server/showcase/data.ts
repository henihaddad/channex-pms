/**
 * The sample portfolio behind `/api/v1/test/showcase`: ten places in Portugal, the people who
 * stay in them, and what they write. Every name, address and message is invented.
 */
export interface ShowcaseListing {
  key: string;
  title: string;
  kind: "single_unit" | "multi_unit";
  city: string;
  street: string;
  postcode: string;
  lat: string;
  lng: string;
  sleeps: number;
  baseMinor: number;
  /** 0–100: how full this place runs at short notice. */
  demand: number;
  photos: string[];
  description: string;
  amenities: string[];
  roomTypes?: Array<{
    title: string;
    countOfRooms: number;
    occAdults: number;
    baseMinor: number;
    unitNames: string[];
  }>;
  channels: Array<"AirBNB" | "BookingCom" | "VRBO">;
}

const BASICS = ["Wi-Fi", "Kitchen", "Washing machine", "Heating", "Hair dryer", "Iron"];

export const LISTINGS: ShowcaseListing[] = [
  {
    key: "alfama",
    title: "Alfama Loft",
    kind: "single_unit",
    city: "Lisbon",
    street: "Rua dos Remédios 41",
    postcode: "1100-442",
    lat: "38.7126",
    lng: "-9.1263",
    sleeps: 2,
    baseMinor: 9500,
    demand: 86,
    photos: ["alfama", "bedroom", "kitchen", "tram", "terrace", "bath"],
    description:
      "A quiet one-bedroom loft on a stepped street in Alfama, five minutes from the castle.",
    amenities: [...BASICS, "Air conditioning", "City view"],
    channels: ["AirBNB", "BookingCom"],
  },
  {
    key: "belem",
    title: "Belém Garden House",
    kind: "single_unit",
    city: "Lisbon",
    street: "Rua do Embaixador 12",
    postcode: "1300-217",
    lat: "38.6989",
    lng: "-9.2005",
    sleeps: 6,
    baseMinor: 21000,
    demand: 74,
    photos: ["garden", "living", "bedroom", "kitchen", "river", "bath"],
    description:
      "A three-bedroom family house with a walled garden, near the river and the monastery.",
    amenities: [...BASICS, "Garden", "Parking", "Cot", "High chair", "Barbecue"],
    channels: ["AirBNB", "BookingCom", "VRBO"],
  },
  {
    key: "chiado",
    title: "Chiado Rooftop",
    kind: "single_unit",
    city: "Lisbon",
    street: "Rua Ivens 58",
    postcode: "1200-227",
    lat: "38.7106",
    lng: "-9.1410",
    sleeps: 4,
    baseMinor: 16500,
    demand: 90,
    photos: ["rooftop", "living", "bedroom", "terrace", "bath"],
    description: "Two bedrooms and a private roof terrace above the busiest square in Chiado.",
    amenities: [...BASICS, "Air conditioning", "Terrace", "Lift", "Dishwasher"],
    channels: ["AirBNB", "BookingCom"],
  },
  {
    key: "principe",
    title: "Príncipe Real Studio",
    kind: "single_unit",
    city: "Lisbon",
    street: "Rua da Escola Politécnica 88",
    postcode: "1250-102",
    lat: "38.7170",
    lng: "-9.1503",
    sleeps: 2,
    baseMinor: 8500,
    demand: 68,
    photos: ["bedroom", "kitchen", "garden", "bath"],
    description: "A compact studio beside the garden, made for couples and work trips.",
    amenities: [...BASICS, "Desk", "Air conditioning"],
    channels: ["AirBNB", "BookingCom"],
  },
  {
    key: "cascais",
    title: "Cascais Sea View",
    kind: "single_unit",
    city: "Cascais",
    street: "Avenida Rei Humberto II 7",
    postcode: "2750-800",
    lat: "38.6929",
    lng: "-9.4215",
    sleeps: 5,
    baseMinor: 19000,
    demand: 62,
    photos: ["sea", "living", "terrace", "bedroom", "kitchen"],
    description: "Two bedrooms and a sofa bed over the marina, with the sea in every window.",
    amenities: [...BASICS, "Sea view", "Parking", "Terrace", "Pool"],
    channels: ["AirBNB", "BookingCom", "VRBO"],
  },
  {
    key: "sintra",
    title: "Sintra Forest Cottage",
    kind: "single_unit",
    city: "Sintra",
    street: "Caminho dos Castanhais 3",
    postcode: "2710-405",
    lat: "38.7880",
    lng: "-9.3908",
    sleeps: 4,
    baseMinor: 14000,
    demand: 48,
    photos: ["forest", "living", "bedroom", "garden"],
    description: "A stone cottage under the chestnuts, ten minutes on foot from Pena Palace.",
    amenities: [...BASICS, "Fireplace", "Garden", "Parking"],
    channels: ["AirBNB"],
  },
  {
    key: "ribeira",
    title: "Ribeira Duplex",
    kind: "single_unit",
    city: "Porto",
    street: "Rua da Fonte Taurina 25",
    postcode: "4050-270",
    lat: "41.1406",
    lng: "-8.6146",
    sleeps: 4,
    baseMinor: 12000,
    demand: 78,
    photos: ["river", "living", "bedroom", "kitchen", "tram"],
    description: "Two floors on the Ribeira waterfront, facing the port wine lodges.",
    amenities: [...BASICS, "River view", "Air conditioning", "Dishwasher"],
    channels: ["AirBNB", "BookingCom"],
  },
  {
    key: "foz",
    title: "Foz Beach Flat",
    kind: "single_unit",
    city: "Porto",
    street: "Rua do Passeio Alegre 140",
    postcode: "4150-570",
    lat: "41.1494",
    lng: "-8.6747",
    sleeps: 3,
    baseMinor: 11000,
    demand: 55,
    photos: ["sea", "bedroom", "living", "bath"],
    description: "One bedroom and a sofa bed, a street back from the Foz promenade.",
    amenities: [...BASICS, "Beach nearby", "Lift"],
    channels: ["AirBNB", "BookingCom"],
  },
  {
    key: "ericeira",
    title: "Ericeira Surf House",
    kind: "single_unit",
    city: "Ericeira",
    street: "Rua do Norte 19",
    postcode: "2655-338",
    lat: "38.9631",
    lng: "-9.4170",
    sleeps: 8,
    baseMinor: 23000,
    demand: 58,
    photos: ["surf", "living", "terrace", "bedroom", "kitchen"],
    description: "Four bedrooms, a board rack and a long table, two minutes from the beach.",
    amenities: [...BASICS, "Terrace", "Barbecue", "Surfboard storage", "Parking"],
    channels: ["AirBNB", "BookingCom", "VRBO"],
  },
  {
    key: "largo",
    title: "Casa do Largo",
    kind: "multi_unit",
    city: "Lisbon",
    street: "Largo do Carmo 9",
    postcode: "1200-092",
    lat: "38.7120",
    lng: "-9.1408",
    sleeps: 2,
    baseMinor: 11500,
    demand: 72,
    photos: ["facade", "bedroom", "breakfast", "living", "bath"],
    description: "A seven-room guesthouse on the Carmo square, breakfast on the first floor.",
    amenities: ["Wi-Fi", "Breakfast", "Air conditioning", "Lift", "Daily cleaning"],
    roomTypes: [
      {
        title: "Double Room",
        countOfRooms: 4,
        occAdults: 2,
        baseMinor: 11500,
        unitNames: ["101", "102", "201", "202"],
      },
      {
        title: "Twin Room",
        countOfRooms: 2,
        occAdults: 2,
        baseMinor: 10500,
        unitNames: ["103", "203"],
      },
      {
        title: "Family Suite",
        countOfRooms: 1,
        occAdults: 4,
        baseMinor: 18500,
        unitNames: ["301"],
      },
    ],
    channels: ["BookingCom", "AirBNB"],
  },
];

/** [first name, surname, country, language] */
export const GUESTS: Array<[string, string, string, string]> = [
  ["Clara", "Dubois", "FR", "fr"],
  ["Marco", "Bellini", "IT", "it"],
  ["Hannah", "Weber", "DE", "de"],
  ["James", "Whitfield", "GB", "en"],
  ["Lucía", "Navarro", "ES", "es"],
  ["Emily", "Carter", "US", "en"],
  ["Pieter", "van Dijk", "NL", "nl"],
  ["Sofia", "Lindqvist", "SE", "sv"],
  ["Thomas", "Moreau", "FR", "fr"],
  ["Giulia", "Romano", "IT", "it"],
  ["Jonas", "Keller", "DE", "de"],
  ["Olivia", "Hughes", "GB", "en"],
  ["Diego", "Torres", "ES", "es"],
  ["Michael", "Reed", "US", "en"],
  ["Anouk", "de Vries", "NL", "nl"],
  ["Erik", "Johansen", "NO", "no"],
  ["Camille", "Laurent", "FR", "fr"],
  ["Luca", "Ferrari", "IT", "it"],
  ["Lena", "Schmitt", "DE", "de"],
  ["Charlotte", "Evans", "GB", "en"],
  ["Pablo", "Ortega", "ES", "es"],
  ["Sarah", "Mitchell", "US", "en"],
  ["Bram", "Visser", "NL", "nl"],
  ["Freja", "Nielsen", "DK", "da"],
  ["Julien", "Petit", "FR", "fr"],
  ["Chiara", "Conti", "IT", "it"],
  ["Felix", "Braun", "DE", "de"],
  ["Harriet", "Cole", "GB", "en"],
  ["Carmen", "Vidal", "ES", "es"],
  ["Daniel", "Brooks", "US", "en"],
  ["Mariana", "Azevedo", "BR", "pt"],
  ["Rafael", "Monteiro", "BR", "pt"],
  ["Yuki", "Tanaka", "JP", "ja"],
  ["Min-jun", "Park", "KR", "ko"],
  ["Aoife", "Murphy", "IE", "en"],
  ["Liam", "O’Connor", "IE", "en"],
  ["Noor", "Haddad", "AE", "ar"],
  ["Elif", "Demir", "TR", "tr"],
  ["Kasia", "Nowak", "PL", "pl"],
  ["Tomáš", "Dvořák", "CZ", "cs"],
  ["Nora", "Becker", "DE", "de"],
  ["Paul", "Lefèvre", "FR", "fr"],
  ["Alice", "Martin", "FR", "fr"],
  ["Matteo", "Greco", "IT", "it"],
  ["Sven", "Larsson", "SE", "sv"],
  ["Grace", "Walker", "GB", "en"],
  ["Henry", "Foster", "US", "en"],
  ["Ruth", "Adler", "US", "en"],
  ["Inés", "Castro", "ES", "es"],
  ["Javier", "Molina", "ES", "es"],
  ["Sanne", "Bakker", "NL", "nl"],
  ["Mads", "Kristensen", "DK", "da"],
  ["Ingrid", "Solberg", "NO", "no"],
  ["Katharina", "Vogel", "DE", "de"],
  ["Omar", "Farouk", "EG", "ar"],
  ["Beatriz", "Rocha", "BR", "pt"],
  ["Wei", "Chen", "SG", "en"],
  ["Priya", "Nair", "IN", "en"],
  ["Zofia", "Kowalska", "PL", "pl"],
  ["Andrei", "Popescu", "RO", "ro"],
];

/**
 * The stays around today that the conversations, the cleans and the doors tell of: the first night
 * counted from today, how many nights, and what the guest speaks. Chance draws the rest around them.
 */
export const STORY: Record<
  string,
  ReadonlyArray<readonly [from: number, nights: number, language: string]>
> = {
  alfama: [
    [-1, 3, "en"],
    [2, 4, "nl"],
  ],
  belem: [
    [-2, 7, "fr"],
    [5, 7, "en"],
  ],
  chiado: [
    [-3, 5, "en"],
    [2, 5, "fr"],
  ],
  principe: [
    [-4, 4, "es"],
    [0, 3, "de"],
  ],
  cascais: [
    [-3, 3, "en"],
    [0, 2, "it"],
    [3, 3, "da"],
    [12, 3, "en"],
  ],
  sintra: [
    [-3, 4, "de"],
    [1, 6, "en"],
  ],
  ribeira: [[-1, 9, "it"]],
  foz: [
    [-7, 4, "en"],
    [-2, 2, "sv"],
    [0, 3, "da"],
  ],
  ericeira: [
    [-1, 3, "fr"],
    [2, 5, "de"],
  ],
};

/** Who cleans where in the days around today. */
export const CLEANS: Record<string, string> = {
  alfama: "Rui Tavares",
  belem: "Rui Tavares",
  chiado: "Ana Marques",
  principe: "Ana Marques",
  cascais: "Ana Marques",
  sintra: "Rui Tavares",
  ericeira: "Fátima Duarte",
  largo: "Rui Tavares",
  ribeira: "Inês Lopes",
  foz: "Inês Lopes",
};

/** Minutes before now, or a day counted from today and an hour there: "-1 18:20". */
export type When = number | `${number} ${number}:${number}`;

export interface ShowcaseThread {
  listing: string;
  /** Which stay the conversation is about, by where it falls relative to today. */
  stay: "in_house" | "next" | "later" | "past" | "inquiry";
  /** What the guest writes in, so the conversation goes to somebody who speaks it. */
  language: string;
  guest?: [string, string, string, string];
  /** When, who, what. */
  messages: Array<[When, "guest" | "host", string]>;
}

export const THREADS: ShowcaseThread[] = [
  {
    listing: "alfama",
    stay: "in_house",
    language: "en",
    messages: [
      ["-1 18:20", "guest", "Hello, we have arrived, the loft is lovely!"],
      ["-1 18:45", "host", "Welcome to Alfama! Let me know if you need anything at all."],
      [
        12,
        "guest",
        "The hot water stopped working this morning. Can someone come and have a look today, please?",
      ],
    ],
  },
  {
    listing: "principe",
    stay: "next",
    language: "de",
    messages: [
      [
        26,
        "guest",
        "Hallo! Wir landen erst um 22:15 Uhr. Wie kommen wir so spät noch in die Wohnung?",
      ],
    ],
  },
  {
    listing: "chiado",
    stay: "next",
    language: "fr",
    messages: [
      [
        "-2 19:30",
        "guest",
        "Bonjour, à quelle heure pouvons-nous arriver ? Notre vol atterrit à 11h.",
      ],
      [
        "-2 20:05",
        "host",
        "Bonjour ! L’arrivée se fait à partir de 16h, mais je regarde si nous pouvons faire mieux.",
      ],
      [
        33,
        "guest",
        "Merci ! Est-ce possible d’arriver à 13h ? Et y a-t-il un parking près de l’appartement ?",
      ],
    ],
  },
  {
    listing: "belem",
    stay: "next",
    language: "en",
    messages: [
      [
        21,
        "guest",
        "Hi! We are travelling with a baby and a toddler. Do you have a cot and a high chair, and is the garden closed off from the street?",
      ],
    ],
  },
  {
    listing: "ribeira",
    stay: "in_house",
    language: "it",
    messages: [
      [
        "-1 20:10",
        "guest",
        "Buonasera! Qual è la password del Wi-Fi? Non la trovo da nessuna parte.",
      ],
      [
        "-1 20:16",
        "host",
        "Buonasera! È sulla scheda accanto al router: rete CasaGuest, password saudade2026.",
      ],
      ["-1 20:31", "guest", "Grazie mille! Tutto perfetto."],
    ],
  },
  {
    listing: "cascais",
    stay: "later",
    language: "en",
    messages: [
      [
        "-4 11:20",
        "guest",
        "Could we add one more person to our booking? My sister would like to join us for the weekend.",
      ],
      ["-4 12:05", "host", "Of course, the flat sleeps five. I will update the booking for you."],
      [58, "guest", "Great, how much more would that be? And can we stay one more night?"],
    ],
  },
  {
    listing: "sintra",
    stay: "next",
    language: "en",
    messages: [[8, "guest", "I need an invoice with my company details, is that possible?"]],
  },
  {
    listing: "foz",
    stay: "past",
    language: "en",
    messages: [
      ["-3 11:10", "guest", "We left the keys in the box. Thank you, we had a wonderful stay!"],
      ["-3 12:40", "host", "Thank you for looking after the flat so well. Come back soon!"],
      [94, "guest", "One thing, I think I left my charger next to the bed. Could you check?"],
    ],
  },
  {
    listing: "largo",
    stay: "next",
    language: "en",
    messages: [
      [
        17,
        "guest",
        "Hello, we are a group of 8 arriving in two cars. Is breakfast included and where can we park?",
      ],
    ],
  },
  {
    listing: "ericeira",
    stay: "inquiry",
    language: "en",
    guest: ["Liam", "O’Connor", "IE", "en"],
    messages: [
      [
        4,
        "guest",
        "Hi, is the house free for a week in spring for 8 people? Would you do a discount for 7 nights?",
      ],
    ],
  },
  {
    listing: "sintra",
    stay: "inquiry",
    language: "pl",
    guest: ["Kasia", "Nowak", "PL", "pl"],
    messages: [
      ["-1 19:05", "guest", "Dzień dobry, czy domek jest przyjazny dla psów?"],
      ["-1 19:40", "host", "Hello Kasia, small dogs are welcome, yes."],
      ["-1 20:02", "guest", "Dziękuję! Zastanowię się i dam znać."],
      ["-1 20:09", "host", "Of course. The dates you asked for are still free today."],
    ],
  },
];

/** What a direct stay pays on top of its nights: the last clean, and the town's tax a person and night. */
export const CHARGES: Record<string, { cleaningMinor: number; cityTaxMinor: number }> = {
  alfama: { cleaningMinor: 4500, cityTaxMinor: 400 },
  belem: { cleaningMinor: 9000, cityTaxMinor: 400 },
  chiado: { cleaningMinor: 6500, cityTaxMinor: 400 },
  principe: { cleaningMinor: 3500, cityTaxMinor: 400 },
  cascais: { cleaningMinor: 7500, cityTaxMinor: 200 },
  sintra: { cleaningMinor: 6000, cityTaxMinor: 200 },
  ribeira: { cleaningMinor: 5500, cityTaxMinor: 300 },
  foz: { cleaningMinor: 5000, cityTaxMinor: 300 },
  ericeira: { cleaningMinor: 11000, cityTaxMinor: 200 },
  largo: { cleaningMinor: 0, cityTaxMinor: 400 },
};

/** Guests who booked with the host themselves, from the first free nights `from` days ahead. */
export const DIRECT: ReadonlyArray<{
  listing: string;
  guest: readonly [string, string];
  language: string;
  adults: number;
  nights: number;
  from: number;
  source: "direct" | "phone";
  /** Paid in full, or by the rules of the place. */
  paid: boolean;
}> = [
  {
    listing: "largo",
    guest: ["Paula", "Reyes"],
    language: "es",
    adults: 2,
    nights: 2,
    from: 3,
    source: "phone",
    paid: true,
  },
  {
    listing: "chiado",
    guest: ["Beatriz", "Salgado"],
    language: "pt",
    adults: 2,
    nights: 4,
    from: 9,
    source: "direct",
    paid: true,
  },
  {
    listing: "belem",
    guest: ["Henrik", "Aalto"],
    language: "en",
    adults: 4,
    nights: 7,
    from: 24,
    source: "direct",
    paid: false,
  },
  {
    listing: "ericeira",
    guest: ["Moritz", "Lang"],
    language: "de",
    adults: 6,
    nights: 5,
    from: 40,
    source: "direct",
    paid: false,
  },
];

/** Airbnb guests who ask first and wait for a yes (spec 09 §9.12). */
export const ASKING: ReadonlyArray<{
  listing: string;
  kind: "reservation_request" | "inquiry";
  guest: string;
  guests: number;
  nights: number;
  from: number;
  minutesAgo: number;
  says?: string;
}> = [
  {
    listing: "cascais",
    kind: "reservation_request",
    guest: "Omar Benali",
    guests: 4,
    nights: 5,
    from: 75,
    minutesAgo: 190,
  },
  {
    listing: "sintra",
    kind: "inquiry",
    guest: "Tomás Herrera",
    guests: 4,
    nights: 4,
    from: 60,
    minutesAgo: 70,
    says: "Hi! We are two couples coming to Portugal for a wedding. Is the cottage quiet at night, and could we leave our bags after check-out until about 4 pm?",
  },
];

/** [listing, rating out of 10, text, days ago, answered?] */
export const REVIEWS: Array<[string, number, string, number, string | null]> = [
  [
    "alfama",
    10,
    "Perfect location and a very responsive host. The loft is exactly like the pictures.",
    2,
    null,
  ],
  [
    "chiado",
    8,
    "Beautiful terrace. It was a bit noisy at night with the windows open, and the instructions for the oven were missing.",
    3,
    null,
  ],
  [
    "belem",
    10,
    "Ideal with children, the garden was a highlight. We will be back next summer.",
    9,
    "Thank you! The garden loved having you too. See you next summer.",
  ],
  [
    "ribeira",
    6,
    "Great view of the river but the flat was not very clean when we arrived and the shower drained slowly.",
    5,
    null,
  ],
  [
    "cascais",
    10,
    "Waking up to the sea is worth every euro.",
    14,
    "Thank you for staying with us!",
  ],
  [
    "largo",
    8,
    "Friendly staff and a great breakfast. The room was small for two suitcases.",
    6,
    null,
  ],
  ["foz", 10, "Spotless, quiet and close to everything. Self check-in was easy.", 20, "Thank you!"],
  ["ericeira", 9, "Fantastic house for a group of surfers. Hot water for eight showers!", 27, null],
];

/** The way to each place; how the door opens is said where guests get their code (`DOORS`). */
export const ARRIVAL: Record<string, string> = {
  alfama:
    "Rua dos Remédios is a stepped street: ask the taxi to stop at Largo do Chafariz de Dentro and walk up for two minutes. Second floor, the blue door.",
  belem:
    "The house is six minutes on foot from Belém station. Look for the green garden gate; you can stop right in front of it to unload.",
  chiado:
    "Baixa-Chiado metro is three minutes away, exit Largo do Chiado. Take the lift to the fifth floor, then one flight of stairs.",
  principe:
    "Rato metro is five minutes away, a little uphill. The studio is on the ground floor, first door on the left.",
  cascais:
    "It is a twelve-minute walk along the marina from Cascais station. Entrance B, third floor, flat 3C.",
  ribeira:
    "Taxis cannot drive into the Ribeira: get out at Praça do Infante and walk down for three minutes. First floor.",
  ericeira:
    "Unload in front of the house and park two streets further up, where it is free. The boards go in the rack on the terrace.",
  largo:
    "Baixa-Chiado metro is four minutes away. Reception is on the first floor and open from 8:00 to 20:00.",
};

export interface ShowcaseDoor {
  way: "fixed" | "per_guest" | "met";
  opens?: "door" | "key_box";
  code?: string;
  digits?: number;
  setter?: "office" | "cleaner";
  notes: Record<string, string>;
  staffNote?: string;
  /** Behind the front door every room has a lock of its own, with a new code for each guest. */
  roomDigits?: number;
  /** So many days ago the way in was said; the guests since then have had a common code. */
  saidDaysAgo: number;
}

/**
 * How guests get into each place (spec 08 §8.4a), one of every kind. Nobody has said it of the
 * house in Ericeira: that question is left open on purpose.
 */
export const DOORS: Record<string, ShowcaseDoor> = {
  alfama: {
    way: "per_guest",
    saidDaysAgo: 190,
    digits: 6,
    notes: {
      en: "The keypad is to the right of the street door. Type your code, press the tick and push. The same code opens the blue door upstairs.",
      fr: "Le digicode est à droite de la porte sur la rue. Tapez votre code, appuyez sur la coche et poussez. Le même code ouvre la porte bleue à l'étage.",
    },
    staffNote:
      "You have your own code in the lock's app. If the battery is flat, the café at number 39 has a key.",
  },
  belem: {
    way: "met",
    saidDaysAgo: 190,
    notes: {
      en: "Ring at the garden gate: Ana is there from 16:00 and shows you the house and the garden. If you come after 21:00, please tell us the day before.",
      fr: "Sonnez au portail du jardin : Ana vous y attend à partir de 16:00 et vous montre la maison et le jardin. Si vous arrivez après 21:00, prévenez-nous la veille.",
    },
    staffNote: "The key of the garden gate hangs in the office, the green one.",
  },
  chiado: {
    way: "per_guest",
    saidDaysAgo: 174,
    digits: 6,
    notes: {
      en: "The street door is open until 20:00; later, type your code there too. Upstairs, type it again and press the tick.",
      fr: "La porte sur la rue est ouverte jusqu'à 20:00 ; ensuite, tapez-y aussi votre code. En haut, tapez-le de nouveau et appuyez sur la coche.",
    },
    staffNote: "You have your own code in the lock's app.",
  },
  principe: {
    way: "fixed",
    saidDaysAgo: 47,
    opens: "key_box",
    code: "2749",
    notes: {
      en: "The key box is on the railing, left of the door. Slide the cover up, press the numbers and pull the handle down. Keep the key with you and put it back when you leave.",
      fr: "La boîte à clés est sur la grille, à gauche de la porte. Levez le cache, appuyez sur les chiffres et tirez la poignée. Gardez la clé avec vous et remettez-la en partant.",
    },
  },
  cascais: {
    way: "per_guest",
    saidDaysAgo: 131,
    opens: "key_box",
    digits: 4,
    setter: "cleaner",
    notes: {
      en: "The key box is beside the intercom of entrance B. Turn the wheels to your code and pull the front down.",
      fr: "La boîte à clés est à côté de l'interphone, entrée B. Tournez les molettes jusqu'à votre code et tirez la façade vers le bas.",
    },
    staffNote:
      "To change the code, open the box, push the small lever inside to the right, turn the wheels to the new code and push the lever back.",
  },
  sintra: {
    way: "fixed",
    saidDaysAgo: 88,
    opens: "key_box",
    code: "5183",
    notes: {
      en: "The key box is under the porch, behind the lantern. The big key is for the cottage, the small one for the woodshed.",
    },
  },
  ribeira: {
    way: "per_guest",
    saidDaysAgo: 131,
    digits: 5,
    setter: "cleaner",
    notes: {
      en: "The keypad is on the door of the flat. Press C, then your code, and turn the knob.",
      fr: "Le clavier est sur la porte de l'appartement. Appuyez sur C, puis tapez votre code et tournez la poignée.",
    },
    staffNote:
      "To change the code, follow the card in the kitchen drawer. Try the new one with the door open.",
  },
  foz: {
    way: "fixed",
    saidDaysAgo: 26,
    opens: "key_box",
    code: "9264",
    notes: {
      en: "The key box is inside the entrance hall, on the wall to the left. The hall is open during the day; after 21:00 ring 2A and we open for you.",
    },
  },
  largo: {
    way: "fixed",
    saidDaysAgo: 61,
    code: "4071",
    notes: {
      en: "Reception is open from 8:00 to 20:00. After that, the first code opens the street door and the second one your room.",
      fr: "La réception est ouverte de 8:00 à 20:00. Ensuite, le premier code ouvre la porte sur la rue et le second votre chambre.",
    },
    staffNote: "The master key is in the safe at reception.",
    roomDigits: 4,
  },
};

export const GUIDE: Record<string, { body: string; fields?: Record<string, string> }> = {
  parking: {
    body: "The street is residents only. The Chão do Loureiro car park is six minutes on foot and costs about 18 euros a day.",
  },
  wifi: { body: "", fields: { name: "CasaGuest", password: "saudade2026" } },
  house_rules: { body: "No smoking inside. Quiet after 22:00. No parties." },
  heating: {
    body: "Hot water is gas: if it stops, press the reset button on the boiler in the kitchen cupboard and wait one minute.",
  },
  local_tips: {
    body: "Dinner at Taberna da Rua, five minutes away. The best view is Miradouro da Graça at sunset.",
  },
  departure: {
    body: "Check-out is at 11:00. Close the windows and pull the door shut. A key from a box goes back into the box.",
  },
  emergency: {
    body: "Call us first for anything in the flat. In an emergency call 112.",
    fields: { phone: "+351 210 000 000" },
  },
};
