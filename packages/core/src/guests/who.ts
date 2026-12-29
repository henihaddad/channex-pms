import { channelKey } from "../pricing/defaults.js";
import { byText } from "../shared/order.js";
import { latinDigits } from "../shared/digits.js";

/** What is said about who books: by a channel, by the booking page or by staff. */
export interface Booker {
  name: string;
  surname: string;
  email?: string | null | undefined;
  phone?: string | null | undefined;
  country?: string | null | undefined;
}

/** Letters without a plain form of their own, as channels write them that only know English. */
const SPELT: Readonly<Record<string, string>> = {
  ...{ ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ð: "d", þ: "th", ł: "l", ı: "i" },
};
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "herr", "frau", "mme", "mlle"]);

/**
 * The words of a name as they are compared. The same person is "Jürgen O’Brien-Müller" on one channel
 * and "MUELLER JUERGEN OBRIEN" on the next: accents, capitals, order and punctuation say nothing, and
 * neither does a title in front.
 */
export function nameWords(...parts: readonly string[]): string[] {
  const words = parts
    .join(" ")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’`´]/g, "")
    .replace(/[ßæœøđðþłı]/g, (letter) => SPELT[letter] ?? letter)
    .replace(/([aou])e/g, "$1")
    .replaceAll("aa", "a")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
  // Michael Herr keeps his name
  const first = words.findIndex((word) => !TITLES.has(word));
  return first > 0 ? words.slice(first) : words;
}

/** Words between the names, which one channel keeps and the next one drops. */
const BETWEEN = new Set(
  [
    "de da do das dos di del della du des",
    "van von der den ter ten zu zum",
    "e y el al bin ibn bint",
  ]
    .join(" ")
    .split(" "),
);

/** The names in a name: Ana da Silva is Ana Maria Silva. What begins a name is one, whatever it is. */
function names(words: readonly string[]): readonly string[] {
  const own = words.filter((word, i) => i === 0 || !BETWEEN.has(word));
  return own.length > 1 ? own : words;
}

/** One word is the other, or its first letter. */
function sameWord(a: string, b: string): boolean {
  return a === b || (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));
}

/**
 * Whether two names can be one person's: every word of the shorter one stands in the longer one, as
 * itself or as an initial. A name that is missing contradicts nobody.
 */
export function sameName(a: readonly string[], b: readonly string[]): boolean {
  const [few, many] = [names(a), names(b)].sort((x, y) => x.length - y.length) as [
    string[],
    string[],
  ];
  const left = [...many];
  // whole words first, or an initial would take the partner of one
  return [...few]
    .sort((x, y) => y.length - x.length)
    .every((word) => {
      const exact = left.indexOf(word);
      const at = exact >= 0 ? exact : left.findIndex((other) => sameWord(word, other));
      if (at >= 0) left.splice(at, 1);
      return at >= 0;
    });
}

const inLatin = (words: readonly string[]): boolean =>
  words.some((word) => /\p{Script=Latin}/u.test(word));

/**
 * Two names of one family, one misspelt ("John Smith" and "Jane Smith", "Jon Smith"), or in other
 * letters, where no word can be compared: "Иван Петров" may be Ivan Petrov.
 */
function relatedName(a: readonly string[], b: readonly string[]): boolean {
  return inLatin(a) !== inLatin(b) || a.some((word) => word.length > 2 && b.includes(word));
}

/**
 * What the same full name comes down to on every channel: the first given name and the first surname,
 * in whichever order. It finds names to look at, `sameName` decides. Null for less than a full name.
 */
export function nameKey(name: string, surname: string): string | null {
  const given = nameWords(name).filter((word) => !TITLES.has(word));
  const all = nameWords(surname);
  const own = all.filter((word) => !BETWEEN.has(word));
  const family = own.length > 0 ? own : all;
  const pair =
    given.length > 0 && family.length > 0
      ? [given[0]!, family[0]!]
      : [...given, ...family].filter((_, i, all) => i === 0 || i === all.length - 1);
  return pair.length === 2 && pair.every((word) => word.length > 1)
    ? pair.sort(byText).join(" ")
    : null;
}

/**
 * Hosts of addresses that a channel makes up for one stay, instead of the guest's own. Listed by
 * Mews (help.mews.com, "OTA guest profiles with verified email addresses") and Duve
 * (helpcenter.duve.com, "OTA General Information"), read on 2026-12-28.
 */
const LENT_BY = [
  "guest.airbnb.com",
  "guest.booking.com",
  "expediapartnercentral.com",
  "agoda-messaging.com",
  "agoda.messaging.com",
  "guest.trip.com",
  "messages.homeaway.com",
  "guests.quickconnect.rentals",
];

/**
 * An address the channel lends the guest for this stay: it stops working soon after. Those of the
 * sample company end in `.example`, where no mail can ever arrive.
 */
export function isLentAddress(email: string): boolean {
  const host = email
    .slice(email.lastIndexOf("@") + 1)
    .toLowerCase()
    .replace(/\.example$/, ".com");
  return LENT_BY.some((lent) => host === lent || host.endsWith(`.${lent}`));
}

/** A number that somebody else may have next month: Airbnb lends its guests one per stay. */
export function isLentNumber(otaName: string | null | undefined): boolean {
  return channelKey(otaName ?? null) === "airbnb";
}

/** The mailbox behind an address, however it was typed. Null when it is no address. */
export function mailbox(email: string | null | undefined): string | null {
  const address = (email ?? "").trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at < 1 || at === address.length - 1 || /\s/.test(address)) return null;
  if (isLentAddress(address)) return address;
  const host = address.slice(at + 1);
  const google = host === "gmail.com" || host === "googlemail.com";
  const name = address.slice(0, at);
  const plain = name.slice(0, name.indexOf("+") > 0 ? name.indexOf("+") : undefined);
  return google ? `${plain.replaceAll(".", "")}@gmail.com` : `${plain}@${host}`;
}

/** What every way of writing one telephone number has in common. Null when it is no real number. */
export function phoneEnd(phone: string | null | undefined): string | null {
  const digits = latinDigits(phone ?? "").replace(/\D/g, "");
  const typedForFun = /^(\d)\1*$/.test(digits) || "01234567890".includes(digits);
  return digits.length < 6 || typedForFun ? null : digits.slice(-8);
}

/** A guest on file next to somebody who books. */
export interface KnownGuest extends Booker {
  /** The number belongs to the channel, not to them. */
  phoneLent?: boolean;
}

/**
 * What makes a booking look like a guest we know. `guest`: the address or the number, and nothing in
 * the name against it. `email`, `phone`: only that. `name`: the same full name, and no other country.
 */
export type Likeness = "guest" | "email" | "phone" | "name";

export function likeness(a: KnownGuest, b: KnownGuest): Likeness | null {
  const box = mailbox(a.email);
  const end = phoneEnd(a.phone);
  const email = box !== null && box === mailbox(b.email);
  const phone = end !== null && end === phoneEnd(b.phone);
  const [one, other] = [nameWords(a.name, a.surname), nameWords(b.name, b.surname)];
  if (email || phone) {
    if (sameName(one, other)) return "guest";
    if (email) return "email";
    // a lent number says nothing about somebody of another name
    if (!a.phoneLent && !b.phoneLent) return "phone";
  }
  const key = nameKey(a.name, a.surname);
  const elsewhere = a.country && b.country && a.country !== b.country;
  return key !== null && key === nameKey(b.name, b.surname) && sameName(one, other) && !elsewhere
    ? "name"
    : null;
}

/**
 * Whether a person should look if two guests are one: the same full name under two addresses, as
 * everybody has who books on two channels, or one address and a related name. An agency books for many
 * people with one address: they are not asked about.
 */
export function maybeSameGuest(a: KnownGuest, b: KnownGuest): Likeness | null {
  const like = likeness(a, b);
  if (like !== "email" && like !== "phone") return like;
  return relatedName(nameWords(a.name, a.surname), nameWords(b.name, b.surname)) ? like : null;
}

/**
 * Who of the guests on file it is that books: one with the same address or number whose name does not
 * say otherwise. The address says more than the number, and the latest is the most likely.
 */
export function recognise<T extends KnownGuest & { createdAt: string }>(
  booker: Booker,
  known: readonly T[],
): T | null {
  const rank = (k: T): number =>
    (mailbox(booker.email) !== null && mailbox(booker.email) === mailbox(k.email) ? 2 : 0) +
    (phoneEnd(booker.phone) !== null && phoneEnd(booker.phone) === phoneEnd(k.phone) ? 1 : 0);
  return (
    known
      .filter((k) => likeness(booker, k) === "guest")
      .sort((a, b) => rank(b) - rank(a) || byText(b.createdAt, a.createdAt))[0] ?? null
  );
}
