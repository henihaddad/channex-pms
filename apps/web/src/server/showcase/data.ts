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
];

export interface ShowcaseThread {
  listing: string;
  /** Which stay the conversation is about, by where it falls relative to today. */
  stay: "in_house" | "next" | "later" | "past" | "inquiry";
  /** What the guest writes in, so the conversation goes to somebody who speaks it. */
  language: string;
  guest?: [string, string, string, string];
  /** Minutes before now, who, what. */
  messages: Array<[number, "guest" | "host", string]>;
}

export const THREADS: ShowcaseThread[] = [
  {
    listing: "alfama",
    stay: "in_house",
    language: "en",
    messages: [
      [1500, "guest", "Hello, we have arrived, the loft is lovely!"],
      [1470, "host", "Welcome to Alfama! Let me know if you need anything at all."],
      [
        22,
        "guest",
        "The hot water stopped working this morning and we have to leave for the airport tonight. Can someone come and have a look please?",
      ],
    ],
  },
  {
    listing: "chiado",
    stay: "next",
    language: "fr",
    messages: [
      [2900, "guest", "Bonjour, à quelle heure pouvons-nous arriver ? Notre vol atterrit à 11h."],
      [
        2860,
        "host",
        "Bonjour ! L’arrivée se fait à partir de 16h, mais je regarde si nous pouvons faire mieux.",
      ],
      [
        48,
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
        400,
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
      [900, "guest", "Qual è la password del Wi-Fi? Non la trovo da nessuna parte."],
      [890, "host", "It is on the card by the router: RibeiraGuest / douro2026"],
      [120, "guest", "Grazie mille! Tutto perfetto."],
    ],
  },
  {
    listing: "cascais",
    stay: "later",
    language: "en",
    messages: [
      [
        5000,
        "guest",
        "Could we add one more person to our booking? My sister would like to join us for the weekend.",
      ],
      [4900, "host", "Of course, the flat sleeps five. I will update the booking for you."],
      [190, "guest", "Great, how much more would that be? And can we stay one more night?"],
    ],
  },
  {
    listing: "principe",
    stay: "next",
    language: "en",
    messages: [[60, "guest", "I need an invoice with my company details, is that possible?"]],
  },
  {
    listing: "foz",
    stay: "past",
    language: "en",
    messages: [
      [4300, "guest", "We left the keys in the box. Thank you, we had a wonderful stay!"],
      [4200, "host", "Thank you for looking after the flat so well. Come back soon!"],
      [2600, "guest", "One thing, I think I left my charger next to the bed. Could you check?"],
    ],
  },
  {
    listing: "largo",
    stay: "next",
    language: "en",
    messages: [
      [
        75,
        "guest",
        "Good morning, we are a group of 8 arriving in two cars. Is breakfast included and where can we park?",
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
        35,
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
      [600, "guest", "Dzień dobry, czy domek jest przyjazny dla psów?"],
      [560, "host", "Hello Kasia, small dogs are welcome, yes."],
      [540, "guest", "Dziękuję! Zastanowię się i wrócę do Pana."],
    ],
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

export const GUIDE: Record<string, { body: string; fields?: Record<string, string> }> = {
  arrival: {
    body: "The key box is on the left of the street door. Your code arrives two days before you do. Second floor, blue door.",
  },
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
  departure: { body: "Check-out is at 11:00. Leave the keys in the box and close the windows." },
  emergency: {
    body: "Call us first for anything in the flat. In an emergency call 112.",
    fields: { phone: "+351 210 000 000" },
  },
};
