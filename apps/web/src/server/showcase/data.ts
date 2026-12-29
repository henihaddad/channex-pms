/**
 * The sample portfolio behind `/api/v1/test/showcase`: ten places in Portugal, the people who
 * stay in them, and what they write. Every name, address and message is invented.
 */
import type { BlockReason, Extra } from "@pms/core";
import type { SoldBy } from "./people";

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

/** What became of the money of the few guests who have a story of their own (`guest-money.ts`). */
export type MoneyStory =
  /** Their bank refuses the card they left for the second part. */
  | "refused"
  /** They pay by transfer, and the transfer has not come. */
  | "waits"
  /** No hot water on the first evening: some of it went back to them. */
  | "sorry"
  /** A lamp broke, and part of the deposit was kept. */
  | "broken"
  /** They cancelled in time: what they paid by card is back on it. */
  | "back"
  /** So did they, but it came by transfer: somebody here has to send it back. */
  | "to_send";

/** A stay that something tells of: a conversation, a clean, a door or a payment. */
export interface Told {
  /** The first night, counted from today. */
  from: number;
  nights: number;
  /** What the guest speaks. */
  language: string;
  /** Who sold it and how many days ago, where that is a part of the story. */
  soldBy?: SoldBy;
  bookedDaysAgo?: number;
  money?: MoneyStory;
}
const told = (
  from: number,
  nights: number,
  language: string,
  more: Omit<Told, "from" | "nights" | "language"> = {},
): Told => ({ from, nights, language, ...more });

/** The stays that are told of, place by place. Chance draws the rest around them. */
export const STORY: Record<string, readonly Told[]> = {
  alfama: [
    told(-13, 4, "es", { soldBy: "direct", bookedDaysAgo: 71, money: "sorry" }),
    told(-1, 3, "en"),
    // asked for the price a week before, as every guest of Booking.com is since lately, and paid it
    told(2, 4, "nl", { soldBy: "BookingCom", bookedDaysAgo: 5 }),
  ],
  belem: [
    told(-2, 7, "fr"),
    // booked yesterday for next week: asked for the price at once, and has not paid it yet
    told(5, 7, "en", { soldBy: "BookingCom", bookedDaysAgo: 1 }),
  ],
  chiado: [told(-3, 5, "en"), told(2, 5, "fr")],
  principe: [
    told(-4, 4, "es"),
    told(0, 3, "de"),
    told(36, 3, "fr", { soldBy: "direct", bookedDaysAgo: 4, money: "waits" }),
  ],
  cascais: [
    told(-9, 4, "fr", { soldBy: "direct", bookedDaysAgo: 48, money: "broken" }),
    told(-3, 3, "en"),
    told(0, 2, "it"),
    told(3, 3, "da"),
    told(12, 3, "en", { soldBy: "BookingCom", bookedDaysAgo: 9 }),
  ],
  // in the house, and the deposit is with us
  sintra: [told(-3, 4, "de", { soldBy: "direct", bookedDaysAgo: 57 }), told(1, 6, "en")],
  ribeira: [told(-1, 9, "it")],
  foz: [
    told(-7, 4, "en"),
    told(-2, 2, "sv"),
    told(0, 3, "da"),
    told(27, 3, "en", { soldBy: "direct", bookedDaysAgo: 76, money: "refused" }),
  ],
  ericeira: [told(-1, 3, "fr"), told(2, 5, "de", { soldBy: "direct", bookedDaysAgo: 49 })],
};

/** Whose guests changed their mind in these days after they had booked with the host themselves. */
export const CHANGED_THEIR_MIND: Readonly<Record<string, MoneyStory>> = {
  chiado: "back",
  cascais: "to_send",
};

/** Nights nobody can book, counted from today: an owner's own week, and one for the workmen. */
export const KEPT: ReadonlyArray<{
  listing: string;
  from: number;
  nights: number;
  reason: BlockReason;
  note: string;
}> = [
  {
    listing: "belem",
    from: 96,
    nights: 7,
    reason: "owner_stay",
    note: "Teresa and her family",
  },
  {
    listing: "ericeira",
    from: 30,
    nights: 4,
    reason: "renovation",
    note: "New floor in the living room",
  },
];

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
  /** Who has taken it on; nobody, and it waits for whoever comes first. */
  whose?: "sofia" | "host";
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
    whose: "sofia",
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
    whose: "host",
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

/**
 * What guests of the last weeks have written in between and Sofia has answered: true of every home.
 * So many days before they come, after they have come or after they have left; and so many minutes
 * after the word before it.
 */
export const EXCHANGES: ReadonlyArray<{
  language: string;
  when: readonly ["before" | "there" | "after", number];
  time: string;
  words: readonly [
    guest: string,
    ...rest: ReadonlyArray<readonly [minutes: number, words: string]>,
  ];
}> = [
  {
    ...{ language: "en", when: ["before", 6], time: "10:12" },
    words: [
      "Hi! Our flight lands at 9 in the morning. Could we drop our bags off before check-in?",
      [12, "Hi {name}, of course. Come by from 10:00, somebody will be there to take them."],
      [5, "Perfect, see you then!"],
    ],
  },
  {
    ...{ language: "de", when: ["before", 5], time: "18:22" },
    words: [
      "Hallo, gibt es in der Nähe einen Bäcker?",
      [15, "Hallo {name}, ja, gleich um die Ecke. Er macht um 7 Uhr auf."],
    ],
  },
  {
    ...{ language: "fr", when: ["before", 7], time: "12:15" },
    words: [
      "Bonjour, y a-t-il un lit bébé dans le logement ?",
      [11, "Bonjour {name}, oui, nous l’installons pour vous avant votre arrivée."],
      [3, "Super, merci !"],
    ],
  },
  {
    ...{ language: "en", when: ["there", 1], time: "20:15" },
    words: [
      "Thank you for the restaurant tip, it was wonderful!",
      [22, "So glad you liked it, {name}! Enjoy the rest of your stay."],
    ],
  },
  {
    ...{ language: "es", when: ["before", 4], time: "17:45" },
    words: [
      "Hola, ¿podrían dejarnos un par de almohadas más?",
      [13, "Hola {name}, claro que sí. Estarán en el dormitorio cuando lleguen."],
    ],
  },
  {
    ...{ language: "en", when: ["after", 1], time: "09:05" },
    words: [
      "Hi, I think I left my phone charger in the bedroom. Could you have a look?",
      [40, "Hi {name}, we found it next to the bed. Shall we post it to you?"],
      [14, "That would be great, thank you so much!"],
      [9, "It leaves tomorrow morning. Safe travels!"],
    ],
  },
  {
    ...{ language: "it", when: ["before", 6], time: "15:25" },
    words: [
      "Buongiorno, c’è un ferro da stiro?",
      [9, "Buongiorno {name}, sì, lo trovate nell’armadio dell’ingresso."],
    ],
  },
  {
    ...{ language: "de", when: ["there", 1], time: "08:55" },
    words: [
      "Guten Morgen, haben Sie noch eine zweite Decke für uns?",
      [5, "Guten Morgen {name}, im Schrank im Flur liegen zwei. Reicht das?"],
      [7, "Ja, gefunden. Danke!"],
    ],
  },
  {
    ...{ language: "en", when: ["before", 9], time: "19:05" },
    words: [
      "Hello, do you have a travel cot for our little one?",
      [25, "Hello {name}, yes. We will put it up for you with fresh sheets before you arrive."],
      [6, "You are the best, thank you"],
    ],
  },
  {
    ...{ language: "fr", when: ["there", 1], time: "19:30" },
    words: [
      "Bonsoir, où peut-on acheter du pain le dimanche ?",
      [7, "Bonsoir {name}, la boulangerie au coin de la rue est ouverte jusqu’à 13 h le dimanche."],
    ],
  },
  {
    ...{ language: "pt", when: ["before", 3], time: "13:05" },
    words: [
      "Boa tarde, seria possível termos mais um jogo de toalhas?",
      [8, "Boa tarde {name}, claro. Deixamos tudo no quarto."],
    ],
  },
  {
    ...{ language: "en", when: ["before", 3], time: "14:36" },
    words: [
      "What is the best way to get to you from the airport?",
      [
        17,
        "A taxi is the easiest, {name}. The way by train is in the message you get before you come.",
      ],
      [4, "Taxi it is. Thanks!"],
    ],
  },
  {
    ...{ language: "nl", when: ["before", 5], time: "20:05" },
    words: ["Hallo, is er een föhn aanwezig?", [6, "Hallo {name}, ja, die ligt in de badkamer."]],
  },
  {
    ...{ language: "de", when: ["before", 12], time: "09:40" },
    words: [
      "Guten Tag, könnten wir bitte eine Rechnung auf die Firma bekommen?",
      [
        33,
        "Guten Tag {name}, gern. Schreiben Sie uns Name, Adresse und Steuernummer, dann bekommen Sie sie am Tag der Abreise.",
      ],
    ],
  },
  {
    ...{ language: "en", when: ["before", 2], time: "16:40" },
    words: [
      "Is there a supermarket close by that is open in the evening?",
      [8, "Yes, {name}, five minutes away on foot, and open until 21:00 every day."],
    ],
  },
  {
    ...{ language: "es", when: ["there", 1], time: "11:10" },
    words: [
      "¿Nos recomienda algún sitio para cenar esta noche?",
      [16, "Sí, {name}, en la guía están nuestros favoritos. ¿Quiere que les reservemos mesa?"],
      [5, "Sí, por favor, a las 21:00 para dos"],
      [10, "Hecho. ¡Que aproveche!"],
    ],
  },
  {
    ...{ language: "fr", when: ["before", 2], time: "10:05" },
    words: [
      "Bonjour, peut-on déposer nos valises vers 11 h ?",
      [19, "Bonjour {name}, bien sûr, quelqu’un sera là à partir de 10 h."],
    ],
  },
  {
    ...{ language: "en", when: ["before", 4], time: "11:48" },
    words: [
      "Would it be possible to have a second set of towels?",
      [10, "Of course, {name}. They will be on the bed when you arrive."],
    ],
  },
  {
    ...{ language: "it", when: ["there", 1], time: "09:45" },
    words: [
      "Buongiorno, dove possiamo buttare la spazzatura?",
      [12, "Buongiorno {name}, i bidoni sono accanto al portone, a sinistra."],
    ],
  },
  {
    ...{ language: "de", when: ["before", 3], time: "21:10" },
    words: [
      "Hallo, können wir vor Ort Fahrräder leihen?",
      [
        52,
        "Hallo {name}, ja, der Verleih ist zehn Minuten entfernt. Sagen Sie uns, wie viele Sie brauchen, dann reservieren wir sie.",
      ],
    ],
  },
  {
    ...{ language: "pt", when: ["after", 1], time: "10:50" },
    words: [
      "Obrigada por tudo, foi uma estadia maravilhosa!",
      [21, "Obrigada nós, {name}! Voltem sempre."],
    ],
  },
  {
    ...{ language: "fr", when: ["after", 2], time: "14:20" },
    words: [
      "Merci encore pour tout, les enfants veulent déjà revenir !",
      [28, "Avec grand plaisir, {name}. À très bientôt !"],
    ],
  },
  {
    ...{ language: "en", when: ["there", 1], time: "09:20" },
    words: [
      "Good morning! Could we have a late breakfast somewhere on a Monday?",
      [6, "Good morning {name}! The café on the square is open all day. Try the eggs."],
    ],
  },
];

/**
 * What guests ask at night, on the evening they arrive or the one before they leave (spec 09 §9.2b).
 * What stands in the guide is answered without anybody; for the rest there is what Sofia wrote.
 */
export const ASKED_THE_HOUSE: ReadonlyArray<{
  listing: string;
  language: string;
  evening: "first" | "last";
  time: string;
  words: string;
  thanks?: string;
  answer: string;
}> = [
  {
    ...{ listing: "largo", language: "en", evening: "first", time: "21:52" },
    ...{ words: "Hi, what is the Wi-Fi password?", thanks: "Thank you!" },
    answer: "It is on the card beside the bed. Tell us if it does not work.",
  },
  {
    ...{ listing: "largo", language: "fr", evening: "last", time: "22:47" },
    words: "Bonsoir, à quelle heure faut-il libérer la chambre demain ?",
    thanks: "Parfait, merci !",
    answer: "Bonsoir, avant 11 h. Vous pouvez laisser vos bagages à la réception ensuite.",
  },
  {
    ...{ listing: "largo", language: "es", evening: "first", time: "23:20" },
    words: "Hola, ¿cuál es la contraseña del wifi?",
    thanks: "¡Muchas gracias!",
    answer: "Hola, está en la tarjeta junto a la cama.",
  },
  {
    ...{ listing: "largo", language: "de", evening: "last", time: "21:15" },
    words: "Hallo, bis wann müssen wir morgen aus dem Zimmer sein?",
    answer: "Guten Abend, bis 11 Uhr. Ihr Gepäck können Sie danach bei uns lassen.",
  },
  {
    ...{ listing: "largo", language: "it", evening: "first", time: "20:58" },
    words: "Buonasera, qual è la password del Wi-Fi?",
    thanks: "Grazie!",
    answer: "Buonasera, la trova sul biglietto accanto al letto.",
  },
  {
    ...{ listing: "cascais", language: "en", evening: "last", time: "22:05" },
    ...{ words: "What time is check-out tomorrow?", thanks: "Great, thanks" },
    answer: "By 11:00, please. Have a good evening!",
  },
  {
    ...{ listing: "alfama", language: "en", evening: "first", time: "20:31" },
    ...{ words: "Hello, where can we park?", thanks: "Found it, thank you" },
    answer: "The garage at the end of the street has places at night. Shall we show you the way?",
  },
  {
    ...{ listing: "chiado", language: "en", evening: "first", time: "21:40" },
    words: "Where do we take the rubbish?",
    answer: "The bins are behind the green door on the left as you leave the house. Sleep well!",
  },
  {
    ...{ listing: "largo", language: "en", evening: "last", time: "19:12" },
    words: "Is there an iron somewhere? And could a taxi pick us up at five in the morning?",
    answer:
      "The iron is in the wardrobe in the hallway. The taxi is booked for 5:00, it waits in front of the door.",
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

/** What whoever books with the host can have besides, at a home and in the guest house. */
export const EXTRAS: Readonly<
  Record<ShowcaseListing["kind"], ReadonlyArray<Omit<Extra, "id"> & { description: string }>>
> = {
  single_unit: [
    {
      ...{ name: "Airport pick-up", priceMinor: 3_500, per: "stay" },
      description: "One of us waits at the gate with your name. For up to four with their luggage.",
    },
    {
      ...{ name: "Late check-out until 14:00", priceMinor: 3_000, per: "stay" },
      description: "Three more hours in the house on the day you leave.",
    },
  ],
  multi_unit: [
    {
      ...{ name: "Garage under the square", priceMinor: 1_800, per: "night" },
      description: "One car, height up to 2 metres. Come and go as you like.",
    },
  ],
};

/** What guests read who would rather not pay by card. */
export const HOW_TO_PAY =
  "Bank transfer to Saudade Stays, IBAN PT50 0002 0123 1234 5678 9015 4. Please write the number of your booking with it.";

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
