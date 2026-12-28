import type { BookingRevisionPayload, Crypto, LocalDate } from "@pms/core";
import { mulberry32 } from "@pms/connectivity";
import {
  DrizzleGuestRepository,
  DrizzleOperationsRepository,
  joinAlike,
  sealedGuest,
  sql,
  type Tx,
} from "@pms/db";
import type { SeededBooking } from "./workspace.js";

/**
 * The people of the sample portfolio (spec 12 §12.3b, spec 08 §8.12): most come once, some come back,
 * often without the channel that brought them first. One of them is not welcome any more, and has
 * booked again.
 */
export interface SampleGuest {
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
    ...{ countries: ["GB", "US", "IE", "CA", "AU"], language: "en" },
    names:
      "Emma, Olivia, Aoife, Daniel, Marcus, Ethan, Oliver, Grace, Samuel, Jack, Amelia, Harriet, Liam, Priya, Nathan, Rosie, Declan, Isla, Miles, Tessa",
    surnames:
      "Whitfield, Bennett, Brennan, Okafor, Hall, Clarke, Hughes, Murphy, Reid, Turner, Ashworth, Doyle, Fraser, Patel, Sinclair, Walsh, Holloway, Pearce, Quinn, Lawson",
  },
  {
    ...{ countries: ["DE", "DE", "CH", "AT"], language: "de" },
    names:
      "Lukas, Hannah, Jonas, Mia, Anna, Felix, Greta, Moritz, Lena, Paul, Clara, Tobias, Nele, Simon, Ida, Fabian",
    surnames:
      "Brandt, Keller, Weber, Schneider, Fischer, Hoffmann, Vogel, Krüger, Baumann, Seidel, Lorenz, Steiner, Albrecht, Winkler, Haas, Reuter",
  },
  {
    ...{ countries: ["FR", "FR", "BE"], language: "fr" },
    names:
      "Camille, Léa, Chloé, Charlotte, Antoine, Hugo, Manon, Julien, Élise, Baptiste, Margaux, Théo, Lucas, Inès, Adrien, Zoé",
    surnames:
      "Moreau, Lambert, Fontaine, Dubois, Girard, Lefèvre, Marchand, Roussel, Perrin, Gauthier, Chevalier, Renard, Colin, Barbier, Aubert, Masson",
  },
  {
    ...{ countries: ["ES"], language: "es" },
    names: "Lucía, Sofía, Carlos, Mateo, Elena, Pablo, Marta, Diego, Nuria, Javier, Irene, Álvaro",
    surnames:
      "Navarro, Herrera, Ortega, Serrano, Molina, Castro, Vidal, Ibáñez, Rubio, Pastor, Gallego, Soler",
  },
  {
    ...{ countries: ["IT"], language: "it" },
    names:
      "Matteo, Giulia, Leonardo, Francesca, Luca, Elisa, Davide, Martina, Chiara, Andrea, Sara, Lorenzo",
    surnames:
      "Ricci, Conti, Greco, Marino, Colombo, Ferrara, Gallo, Rinaldi, Moretti, Barbieri, Lombardi, Sala",
  },
  {
    ...{ countries: ["NL"], language: "en" },
    names: "Sanne, Pieter, Fleur, Daan, Lotte, Bram, Maud, Thijs",
    surnames: "de Vries, Janssen, van Dijk, Bakker, Visser, Smit, Mulder, de Groot",
  },
  {
    ...{ countries: ["NO", "SE", "DK"], language: "en" },
    names: "Ingrid, Noah, Elin, Freya, Astrid, Emil, Sigrid, Oskar, Maja, Henrik",
    surnames:
      "Larsen, Lindqvist, Bergström, Nielsen, Holm, Dahl, Nyberg, Sørensen, Hansen, Ekström",
  },
  {
    ...{ countries: ["PL"], language: "en" },
    names: "Tomasz, Katarzyna, Zofia, Piotr, Maja, Jakub",
    surnames: "Wójcik, Nowak, Kamiński, Zieliński, Mazur, Dudek",
  },
  {
    ...{ countries: ["PT", "BR"], language: "pt" },
    names:
      "Rafael, Inês, Beatriz, Tiago, Mariana, Duarte, Catarina, Gonçalo, Leonor, Bruno, Helena, Vasco",
    surnames:
      "Almeida, Carvalho, Souza, Ferreira, Teixeira, Moura, Pinheiro, Tavares, Barros, Fonseca, Queiroz, Antunes",
  },
  {
    ...{ countries: ["TN", "MA"], language: "fr" },
    names: "Youssef, Leïla, Selim, Nour, Karim, Amira",
    surnames: "Ben Salah, Belhaj, Mansour, Trabelsi, Bouazizi, Chérif",
  },
];

/** Has the whole house for a weekend. */
export const PARTY_HOST: SampleGuest = {
  ...{ name: "Rafael", surname: "Almeida", country: "BR", language: "pt" },
};
/** Booked on the own site and changed their mind. */
export const CHANGED_MIND: SampleGuest = {
  ...{ name: "Ingrid", surname: "Larsen", country: "NO", language: "en" },
};

/** Everybody there is, in an order of its own. */
function everybody(rand: () => number): SampleGuest[] {
  const all = PEOPLE.flatMap(({ countries, language, names, surnames }) =>
    names.split(", ").flatMap((name, i) =>
      surnames.split(", ").map((surname, k) => ({
        ...{ name, surname, language },
        country: countries[(i * 7 + k) % countries.length]!,
      })),
    ),
  ).filter((g) =>
    [PARTY_HOST, CHANGED_MIND].every((x) => x.name !== g.name || x.surname !== g.surname),
  );
  for (const i of [...all.keys()].reverse()) {
    const k = Math.floor(rand() * (i + 1));
    [all[i], all[k]] = [all[k]!, all[i]!];
  }
  return all;
}

/** How many of those who book have been here before: with the host, and on a channel. */
const BACK = { direct: 0.45, channel: 0.07 };

interface StayOfSomebody {
  channel: { name: string };
  arrival: LocalDate;
  departure: LocalDate;
  bookedOn: LocalDate;
  /** Somebody in particular; everybody else is drawn. */
  guest?: SampleGuest;
}

/** Who has which stay. Nobody comes back before they have been here. */
export function whoStays<S extends StayOfSomebody>(
  stays: readonly S[],
  seed: number,
): Array<S & { guest: SampleGuest }> {
  const rand = mulberry32(seed);
  const people = everybody(rand);
  let next = 0;
  /** One entry for every stay: who has come twice is the likeliest to come again. */
  const been: Array<{ guest: SampleGuest; until: LocalDate }> = [];
  const until = new Map<SampleGuest, LocalDate>();
  const guests = new Map<S, SampleGuest>();
  const byDay = [...stays].sort((a, b) => a.bookedOn.compare(b.bookedOn));
  for (const s of byDay) {
    const back = rand() < (s.channel.name === "direct" ? BACK.direct : BACK.channel);
    const free = back ? been.filter((x) => !until.get(x.guest)!.isAfter(s.bookedOn)) : [];
    const guest =
      s.guest ?? free[Math.floor(rand() * free.length)]?.guest ?? people[next++ % people.length]!;
    guests.set(s, guest);
    been.push({ guest, until: s.departure });
    const last = until.get(guest);
    until.set(guest, last && last.isAfter(s.departure) ? last : s.departure);
  }
  return stays.map((s) => ({ ...s, guest: guests.get(s)! }));
}

const CALLING: Readonly<Record<string, string>> = {
  ...{ GB: "44", US: "1", IE: "353", CA: "1", AU: "61", DE: "49", CH: "41", AT: "43", FR: "33" },
  ...{ BE: "32", ES: "34", IT: "39", NL: "31", NO: "47", SE: "46", DK: "45", PL: "48", PT: "351" },
  ...{ BR: "55", TN: "216", MA: "212" },
};
/** Under which address a channel hands its guests on: one it lends them for the stay. */
const LENT: Readonly<Record<string, string>> = {
  Airbnb: "guest.airbnb.example",
  "Booking.com": "guest.booking.example",
  Vrbo: "messages.vrbo.example",
  Expedia: "messages.expedia.example",
};
const plain = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll("ø", "o")
    .replaceAll("ł", "l")
    .replace(/[^a-z]+/g, "");

/** How each guest of the sample can be reached, whichever way they book. No country has numbers that begin with three zeros. */
export function contacts(): (
  guest: SampleGuest,
  channel: string,
  i: number,
) => Pick<BookingRevisionPayload["customer"], "email" | "phone"> & { lent: boolean } {
  const numbers = new Map<string, number>();
  return (guest, channel, i) => {
    const who = `${plain(guest.name)}.${plain(guest.surname)}`;
    const n = numbers.get(who) ?? numbers.size + 1;
    numbers.set(who, n);
    const number = (own: number) =>
      `+${CALLING[guest.country]!} 000 ${String(own).padStart(6, "0").replace(/(...)/, "$1 ")}`;
    const lent = LENT[channel];
    return lent
      ? {
          email: `${who}.${String(70_000 + i * 7)}@${lent}`,
          // Airbnb lends the number too
          phone: number(channel === "Airbnb" ? 500_000 + i : 100_000 + n * 37),
          lent: true,
        }
      : { email: `${who}@mail.example`, phone: number(100_000 + n * 37), lent: false };
  };
}

/** The guest row of a booking. An address that ends in `.example` is lent because it is said here. */
export async function sampleGuestRow(
  desk: { orgId: string; crypto: Crypto },
  who: BookingRevisionPayload["customer"],
  at: { channel: string; lent: boolean },
) {
  return {
    ...(await sealedGuest(desk, who, at.channel)),
    ...{ emailLent: at.lent, phoneLent: at.channel === "Airbnb" },
  };
}

const NOTES = [
  "Asks for the quiet room at the back every time. A kettle in the room makes them happy.",
  "Allergic to feathers: synthetic pillows and duvets, please.",
  "Comes with a small dog and leaves the place spotless.",
];
const WHY_NOT =
  "Party with about twenty people on the second night. The neighbours called the police, and two chairs were broken.";
/** Doubts about who is whom that nobody has looked at yet. */
const LEFT_OVER = 4;

/** Somebody who was here once, months ago, through Booking.com, and is now about to come again. */
export function comesAgain<S extends StayOfSomebody & { cancelled: boolean }>(
  stays: ReadonlyArray<S & { guest: SampleGuest }>,
  today: LocalDate,
): { before: S; again: S } | null {
  const times = new Map<SampleGuest, number>();
  for (const s of stays) times.set(s.guest, (times.get(s.guest) ?? 0) + 1);
  const once = stays.filter(
    (s) => !s.cancelled && s.channel.name === "Booking.com" && times.get(s.guest) === 1,
  );
  const before = once.find((s) => {
    const ago = s.departure.daysUntil(today);
    return ago >= 40 && ago <= 80;
  });
  const again = once
    .filter((s) => today.daysUntil(s.arrival) > 8 && s.bookedOn.daysUntil(today) < 30)
    .sort((a, b) => a.arrival.compare(b.arrival))[0];
  return before && again && before.departure.isBefore(again.bookedOn) ? { before, again } : null;
}

/** What the host has said about their guests so far. */
export async function sampleRegulars(
  tx: Tx,
  crypto: Crypto,
  orgId: string,
  bookings: readonly SeededBooking[],
  at: { by: string; today: LocalDate; barred: SampleGuest | null },
): Promise<void> {
  const desk = { tx, orgId, crypto };
  const guests = new DrizzleGuestRepository(tx, orgId, crypto);
  await joinAlike(desk);
  // the same name through Airbnb twice: only a person can say whether it is one
  for (const pair of (await guests.pile()).slice(LEFT_OVER))
    await guests.join((await guests.personOf(pair.one))!, (await guests.personOf(pair.other))!);
  await tx.execute(sql`
    update guest g set news_at = b.created_at from booking b
    where b.org_id = ${orgId} and b.guest_id = g.id and b.ota_name = 'direct' and abs(hashtext(g.id::text)) % 5 < 3`);

  const barred = at.barred && bookings.find((b) => b.stay.guest === at.barred);
  if (barred)
    await guests.bar((await guests.personOf(barred.guestId))!, {
      ...{ why: WHY_NOT, by: at.by },
      at: `${barred.stay.departure.plusDays(1).toString()}T09:30:00Z`,
    });
  // whoever has been here and is about to come again
  const been = new Set(
    bookings.filter((b) => b.stay.departure.isBefore(at.today)).map((b) => b.stay.guest),
  );
  const regulars = bookings
    .filter((b) => !b.stay.arrival.isBefore(at.today) && !b.stay.cancelled)
    .filter((b) => been.has(b.stay.guest) && b.stay.guest !== at.barred)
    .sort((a, b) => a.stay.arrival.compare(b.stay.arrival));
  const ops = new DrizzleOperationsRepository(tx, orgId);
  for (const [i, body] of NOTES.entries()) {
    const guest = regulars[i]?.guestId;
    if (guest)
      await ops.addNote({
        ...{ subjectType: "guest", subjectId: guest, body, authorId: at.by, pinned: true },
      });
  }
}
