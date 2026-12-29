import type { BookingRevisionPayload, LocalDate } from "@pms/core";

/** Chance that comes out the same every time: numbers from 0 to 1, from a seed. */
export type Rng = () => number;
export const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

/**
 * The people of the sample portfolio (spec 12 §12.3b): who they are, how a channel hands them on,
 * and what they said when they booked. Every one of them is invented.
 */

/** Who sells a stay: a channel, or the host themselves. */
export type SoldBy = "AirBNB" | "BookingCom" | "VRBO" | "direct";

export interface ShowcaseGuest {
  name: string;
  surname: string;
  country: string;
  language: string;
}

/** Any first name of a country goes with any surname of it: more people than a year has stays. */
const PEOPLE: ReadonlyArray<{
  countries: readonly string[];
  language: string;
  names: string;
  surnames: string;
}> = [
  {
    ...{ countries: ["GB", "US", "GB", "IE", "US", "CA", "AU"], language: "en" },
    names:
      "James, Emily, Olivia, Michael, Charlotte, Sarah, Harriet, Daniel, Aoife, Grace, Henry, Ruth, Oliver, Amelia, Declan, Isla, Miles, Tessa",
    surnames:
      "Whitfield, Carter, Hughes, Reed, Evans, Mitchell, Cole, Brooks, Murphy, Walker, Foster, Adler, Bennett, Doyle, Fraser, Holloway, Pearce, Quinn",
  },
  {
    ...{ countries: ["DE", "DE", "AT", "DE", "CH"], language: "de" },
    names:
      "Hannah, Jonas, Lena, Felix, Nora, Katharina, Lukas, Greta, Tobias, Mia, Paul, Clara, Simon, Ida, Fabian, Anna",
    surnames:
      "Weber, Keller, Schmitt, Braun, Becker, Vogel, Brandt, Hoffmann, Krüger, Baumann, Seidel, Lorenz, Steiner, Winkler, Haas, Reuter",
  },
  {
    ...{ countries: ["FR", "FR", "BE", "FR", "CH"], language: "fr" },
    names:
      "Clara, Thomas, Camille, Julien, Alice, Paul, Antoine, Léa, Hugo, Manon, Élise, Baptiste, Margaux, Théo, Adrien, Zoé",
    surnames:
      "Dubois, Moreau, Laurent, Petit, Lefèvre, Martin, Fontaine, Girard, Marchand, Roussel, Perrin, Gauthier, Chevalier, Renard, Barbier, Masson",
  },
  {
    ...{ countries: ["ES"], language: "es" },
    names: "Lucía, Diego, Pablo, Carmen, Inés, Javier, Marta, Elena, Carlos, Nuria, Irene, Álvaro",
    surnames:
      "Navarro, Torres, Ortega, Vidal, Castro, Molina, Serrano, Ibáñez, Rubio, Pastor, Gallego, Soler",
  },
  {
    ...{ countries: ["IT"], language: "it" },
    names:
      "Marco, Giulia, Luca, Chiara, Matteo, Francesca, Davide, Martina, Elisa, Lorenzo, Sara, Andrea",
    surnames:
      "Bellini, Romano, Ferrari, Conti, Greco, Ricci, Marino, Colombo, Gallo, Rinaldi, Moretti, Lombardi",
  },
  {
    ...{ countries: ["NL", "NL", "BE"], language: "nl" },
    names: "Pieter, Anouk, Bram, Sanne, Fleur, Daan, Lotte, Maud, Thijs, Joost",
    surnames:
      "van Dijk, de Vries, Visser, Bakker, Janssen, Smit, Mulder, de Groot, Hendriks, Kuipers",
  },
  {
    ...{ countries: ["PT", "BR"], language: "pt" },
    names:
      "Mariana, Rafael, Beatriz, Tiago, Catarina, Gonçalo, Leonor, Bruno, Helena, Vasco, Duarte",
    surnames:
      "Azevedo, Monteiro, Rocha, Carvalho, Souza, Ferreira, Teixeira, Moura, Barros, Fonseca, Queiroz",
  },
  {
    ...{ countries: ["SE"], language: "sv" },
    names: "Sofia, Sven, Elin, Oskar, Astrid, Emil, Maja",
    surnames: "Lindqvist, Larsson, Bergström, Nyberg, Ekström, Holm, Sandberg",
  },
  {
    ...{ countries: ["DK"], language: "da" },
    names: "Freja, Mads, Signe, Rasmus, Karen, Anders, Laura",
    surnames: "Nielsen, Kristensen, Sørensen, Madsen, Østergaard, Bach, Friis",
  },
  {
    ...{ countries: ["NO"], language: "no" },
    names: "Erik, Ingrid, Sigrid, Lars, Marte, Henrik",
    surnames: "Johansen, Solberg, Dahl, Haugen, Strand, Berge",
  },
  {
    ...{ countries: ["PL"], language: "pl" },
    names: "Katarzyna, Zofia, Tomasz, Piotr, Magda, Jakub",
    surnames: "Kowalska, Wójcik, Kamiński, Mazur, Dudek, Zieliński",
  },
  {
    ...{ countries: ["TN", "MA"], language: "fr" },
    names: "Youssef, Leïla, Selim, Nour, Karim, Amira",
    surnames: "Ben Salah, Belhaj, Mansour, Trabelsi, Bouazizi, Chérif",
  },
  {
    ...{ countries: ["AE", "EG"], language: "ar" },
    names: "Noor, Omar, Hala, Tariq, Mona",
    surnames: "Haddad, Farouk, Khoury, Aziz, Saleh",
  },
  {
    ...{ countries: ["JP"], language: "ja" },
    names: "Yuki, Haruto, Aiko, Ren",
    surnames: "Tanaka, Sato, Kobayashi, Mori",
  },
  {
    ...{ countries: ["KR"], language: "ko" },
    names: "Min-jun, Seo-yeon, Ji-ho, Ha-eun",
    surnames: "Park, Kim, Choi, Jung",
  },
  {
    ...{ countries: ["CZ"], language: "cs" },
    names: "Tomáš, Jana, Petr, Lucie",
    surnames: "Dvořák, Svoboda, Marek, Beneš",
  },
  {
    ...{ countries: ["RO"], language: "ro" },
    names: "Andrei, Ioana, Mihai, Elena",
    surnames: "Popescu, Ionescu, Stan, Dumitru",
  },
  {
    ...{ countries: ["TR"], language: "tr" },
    names: "Elif, Deniz, Can, Zeynep",
    surnames: "Demir, Kaya, Yılmaz, Arslan",
  },
  {
    ...{ countries: ["SG", "IN"], language: "en" },
    names: "Wei, Priya, Arjun, Mei",
    surnames: "Chen, Nair, Menon, Tan",
  },
];

/** Somebody the host does not want back: they were here once, and have booked again. */
export const UNWELCOME: ShowcaseGuest = {
  ...{ name: "Rafael", surname: "Almeida", country: "BR", language: "pt" },
};

/** Everybody else there is, each once, in an order of their own. */
export function everybody(r: Rng): ShowcaseGuest[] {
  const all = PEOPLE.flatMap(({ countries, language, names, surnames }) =>
    names.split(", ").flatMap((name, i) =>
      surnames.split(", ").map((surname, k) => ({
        ...{ name, surname, language },
        country: countries[(i * 7 + k) % countries.length]!,
      })),
    ),
  );
  for (const i of [...all.keys()].reverse()) {
    const k = Math.floor(r() * (i + 1));
    [all[i], all[k]] = [all[k]!, all[i]!];
  }
  return all;
}

/** Calling codes; no country has numbers that begin with three zeros. */
const CALLING: Readonly<Record<string, string>> = {
  ...{ GB: "44", US: "1", IE: "353", CA: "1", AU: "61", DE: "49", CH: "41", AT: "43", FR: "33" },
  ...{ BE: "32", ES: "34", IT: "39", NL: "31", NO: "47", SE: "46", DK: "45", PL: "48", PT: "351" },
  ...{ BR: "55", TN: "216", MA: "212", AE: "971", EG: "20", JP: "81", KR: "82", CZ: "420" },
  ...{ RO: "40", TR: "90", SG: "65", IN: "91" },
};

/**
 * Under which address a channel hands its guests on: one that it lends them for the stay. `.example`
 * belongs to nobody (RFC 2606), so nothing written to these people could ever reach anybody.
 */
const LENT: Partial<Readonly<Record<SoldBy, string>>> = {
  AirBNB: "guest.airbnb.example",
  BookingCom: "guest.booking.example",
  VRBO: "messages.homeaway.example",
};

/** Letters that no accent makes. */
const PLAIN: Readonly<Record<string, string>> = { ø: "o", ł: "l", ı: "i" };
export const mailName = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[øłı]/g, (letter) => PLAIN[letter]!)
    .replace(/[^a-z]+/g, "");

/** How a guest can be reached, by who sold them the stay; `i` is the stay, `n` the guest. */
export function reachOf(
  guest: ShowcaseGuest,
  soldBy: SoldBy,
  { i, n }: { i: number; n: number },
): { email: string; phone: string } {
  const who = `${mailName(guest.name)}.${mailName(guest.surname)}`;
  const digits = (own: number) => String(own).padStart(6, "0").replace(/(...)/, "$1 ");
  const number = (own: number) => `+${CALLING[guest.country]!} 000 ${digits(own)}`;
  const lent = LENT[soldBy];
  return {
    email: lent ? `${who}.${String(70_000 + i * 7)}@${lent}` : `${who}@example.com`,
    // Airbnb lends its guests the number too
    phone: number(soldBy === "AirBNB" ? 500_000 + i : 100_000 + n * 37),
  };
}

type Told = Pick<BookingRevisionPayload, "arrivalHour" | "wishes"> & {
  home?: Pick<BookingRevisionPayload["customer"], "address" | "company">;
  terms?: NonNullable<BookingRevisionPayload["rooms"][number]["meta"]>;
};

/** Of a stay, what decides what its guest says and on which terms it was sold. */
interface ToldStay {
  soldBy: SoldBy;
  guest: ShowcaseGuest;
  /** Rooms where breakfast is served. */
  guestHouse: boolean;
  bookedOn: LocalDate;
  arrival: LocalDate;
  nightsMinor: number;
  children: number;
}

/** Booking.com passes a tick box on as a sentence, and what somebody typed as they typed it. */
const TICKED = [
  "You have a booker that would like free parking. (based on availability)",
  "You have a booker that would prefer a quiet room. (based on availability)",
  "You have a booker that would like twin beds. (based on availability)",
];
const TYPED: Readonly<Record<string, readonly string[]>> = {
  en: [
    "We land late, is self check-in possible?",
    "Could you leave the heating on? We arrive in the evening.",
    "My father walks with a stick, a room on the ground floor would help.",
  ],
  fr: ["Nous venons avec un petit chien, est-ce possible ?", "Une chambre calme, s’il vous plaît."],
  de: ["Wir kommen mit zwei Fahrrädern, gibt es einen Abstellplatz?"],
  es: ["Si es posible, una habitación tranquila."],
  it: ["Avremmo bisogno di un lettino per il bambino."],
  nl: ["We komen laat aan, kunnen we zelf inchecken?"],
  pt: ["Podemos deixar as malas antes do check-in?"],
};
const FOR_CHILDREN = "A cot for our youngest, please.";
const HOURS = ["15:30", "16:00", "17:15", "18:00", "20:30", "22:00", "23:30"];
const PROMOTIONS = ["Genius", "Early Booker Deal", "Limited-time Deal"];
/** Where somebody who travels for work wants the invoice: street, postcode, city, company, number. */
const WORKPLACES: Readonly<Record<string, readonly [string, string, string, string, string]>> = {
  DE: ["Lindenstraße 5", "10969", "Berlin", "Brückner Planung GmbH", "DE123456789"],
  ES: ["Calle de las Huertas 21", "28014", "Madrid", "Taller Vega SL", "ESB12345678"],
  FR: ["14 rue des Martyrs", "75009", "Paris", "Atelier Duval SARL", "FR12345678901"],
  GB: ["7 Harbour Lane", "BS1 4RW", "Bristol", "Harbour Lane Design Ltd", "GB123456789"],
  IT: ["Via Solferino 9", "20121", "Milano", "Studio Marin Srl", "IT12345678901"],
  NL: ["Keizersgracht 40", "1015 CR", "Amsterdam", "Van Dam Advies BV", "NL123456789B01"],
};

/**
 * What a guest told the channel when they booked, as the feed writes it (spec 05 §5.6a): Booking.com
 * passes on an hour, wishes and the company; Airbnb leaves such things to the conversation.
 */
export function toldBy(r: Rng, s: ToldStay): Told {
  const typed = s.children > 0 ? FOR_CHILDREN : pick(r, TYPED[s.guest.language] ?? TYPED.en!);
  const hour = r() < 0.5 ? { arrivalHour: pick(r, HOURS) } : {};
  if (s.soldBy === "direct") return { ...hour, ...(r() < 0.3 ? { wishes: [typed] } : {}) };
  if (s.soldBy === "VRBO") return r() < 0.25 ? { wishes: [typed] } : {};
  if (s.soldBy === "AirBNB") return {};
  const wishes = [...(r() < 0.4 ? [pick(r, TICKED)] : []), ...(r() < 0.2 ? [typed] : [])];
  return {
    ...hour,
    ...(wishes.length > 0 ? { wishes } : {}),
    ...(r() < 0.15 ? workplace(s.guest.country) : {}),
    terms: {
      mealPlan: s.guestHouse
        ? "Breakfast is included in the room rate."
        : "No meal is included in this room rate.",
      ...(r() < 0.3 ? { promotions: [pick(r, PROMOTIONS)] } : {}),
      cancelling: cancelling(s, r() < 0.25),
    },
  };
}

function workplace(country: string): Pick<Told, "home"> {
  const at = WORKPLACES[country];
  if (!at) return {};
  const [line, postcode, city, name, number] = at;
  return {
    home: { address: { line, postcode, city }, company: { name, number, numberKind: "VAT" } },
  };
}

/** Free until five days before, or never. */
function cancelling(s: ToldStay, never: boolean): Array<{ from: string; amountMinor: number }> {
  const from = s.arrival.minusDays(5);
  const all = { amountMinor: s.nightsMinor };
  if (never || !from.isAfter(s.bookedOn)) return [{ from: s.bookedOn.toString(), ...all }];
  return [
    { from: s.bookedOn.toString(), amountMinor: 0 },
    { from: from.toString(), ...all },
  ];
}
