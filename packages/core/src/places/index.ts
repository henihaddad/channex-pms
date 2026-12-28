import type { Town } from "../check-in/types.js";
import { COMUNI } from "./italy.generated.js";
import { MUNICIPIOS } from "./spain.generated.js";

/**
 * The towns two authorities want as a code: where Italians were born and got their papers, and
 * where people who live in Spain live. An entry point of its own (`@pms/core/places`), because
 * the two lists weigh half a megabyte and only a server that saves a check-in needs them.
 */
export type TownCountry = "IT" | "ES";
export const hasTownCodes = (country: string | null): country is TownCountry =>
  country === "IT" || country === "ES";

export interface TownHint {
  /** `RM`, where the guest wrote it down. */
  province?: string | null;
  /** The first two digits of a Spanish postal code are the province. */
  postalCode?: string | null;
  /** The day it was true: people were born in places that have been merged since. */
  on?: string | null;
}

export type TownAnswer =
  | { kind: "found"; town: Town }
  /** Several places, or only similar names: the guest picks one. */
  | { kind: "choose"; towns: readonly Town[] }
  | { kind: "unknown" };

interface Entry {
  code: string;
  name: string;
  province: string;
  ended: string | null;
}
interface List {
  entries: readonly Entry[];
  byCode: ReadonlyMap<string, Entry>;
  byName: ReadonlyMap<string, readonly Entry[]>;
  /** Every spelling, for names that are only nearly right. */
  names: readonly (readonly [key: string, entry: Entry])[];
}

const key = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();

const GRAVE: Readonly<Record<string, string>> = { a: "à", e: "è", i: "ì", o: "ò", u: "ù" };
const SMALL = new Set(
  "a al alla allo ai all col con d da dal dalla dei del della delle dell degli di e ed in la le lo nel nell nella sul sulla sull su".split(
    " ",
  ),
);
/** `FORLI' DEL SANNIO` as Italians write it: Forlì del Sannio. */
function italianName(name: string): string {
  return name
    .toLowerCase()
    .replace(/([aeiou])'(?=$|[ /-])/g, (_, v: string) => GRAVE[v]!)
    .replace(/\p{L}+/gu, (w, at: number) =>
      at > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1),
    );
}
/** `Coruña, A` as people say it: A Coruña. */
function spanishName(name: string): string {
  return name
    .split("/")
    .map((part) => {
      const m = /^(.*), (\S+)$/.exec(part.trim());
      if (!m) return part.trim();
      return m[2]!.endsWith("'") ? `${m[2]!}${m[1]!}` : `${m[2]!} ${m[1]!}`;
    })
    .join("/");
}

function build(entries: readonly Entry[], spellings: (name: string) => readonly string[]): List {
  const byName = new Map<string, Entry[]>();
  const names: [string, Entry][] = [];
  for (const e of entries)
    for (const k of new Set(spellings(e.name).map(key))) {
      names.push([k, e]);
      const same = byName.get(k);
      if (same) same.push(e);
      else byName.set(k, [e]);
    }
  return { entries, byCode: new Map(entries.map((e) => [e.code, e])), byName, names };
}

const LISTS: Partial<Record<TownCountry, List>> = {};
function listOf(country: TownCountry): List {
  return (LISTS[country] ??=
    country === "IT"
      ? build(
          COMUNI.trim()
            .split("\n")
            .map((line) => {
              const [code = "", name = "", province = "", ended] = line.split("|");
              return { code, name: italianName(name), province, ended: ended ?? null };
            }),
          (name) => [name],
        )
      : build(
          MUNICIPIOS.trim()
            .split("\n")
            .map((line) => {
              const [code = "", name = ""] = line.split("|");
              return { code, name: spanishName(name), province: code.slice(0, 2), ended: null };
            }),
          // both languages of a place with two names
          (name) => [name, ...name.split("/")],
        ));
}

const asTown = (country: TownCountry, e: Entry): Town => ({
  name: e.name,
  code: e.code,
  province: country === "IT" ? e.province : null,
});

/** Whether one letter more, less or different turns one word into the other. */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length)
    return a.slice(i + 1) === b.slice(i + 1) || swapped(a.slice(i), b.slice(i));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
const swapped = (a: string, b: string): boolean =>
  a.length > 1 && a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2);

/** "Reggio di Calabria" and "Reggio Calabria" are the same place. */
const JOINING = new Set("DI DE DEL DELLA DELLE DEGLI DEI D L LA LE LAS LOS EL Y I E".split(" "));
const MOST = 8;

/** The place a guest wrote down, if it can only be one. */
export function findTown(country: TownCountry, text: string, hint: TownHint = {}): TownAnswer {
  const list = listOf(country);
  // "Castro (BG)" and "Castro, BG" say the province themselves
  const said = /[(,]\s*([A-Za-z]{2})\s*\)?$/.exec(text.trimEnd());
  const wanted = key(said && country === "IT" ? text.slice(0, said.index) : text);
  if (wanted.length < 2) return { kind: "unknown" };
  const province =
    country === "ES"
      ? /^\d{5}$/.test(hint.postalCode ?? "")
        ? hint.postalCode!.slice(0, 2)
        : null
      : ((said?.[1] ?? hint.province ?? null)?.toUpperCase() ?? null);
  const there = (found: readonly Entry[]): readonly Entry[] => {
    const inside = province === null ? [] : found.filter((e) => e.province === province);
    return inside.length > 0 ? inside : found;
  };
  /** Places that still exist before the ones that ended; those only when it was in time. */
  const inTime = (found: readonly Entry[]): readonly Entry[] => {
    const now = found.filter((e) => e.ended === null);
    if (now.length > 0) return now;
    const { on } = hint;
    return found.filter((e) => on === undefined || on === null || e.ended! >= on);
  };
  const answer = (found: readonly Entry[]): TownAnswer =>
    found.length === 0
      ? { kind: "unknown" }
      : { kind: "choose", towns: found.slice(0, MOST).map((e) => asTown(country, e)) };

  const exact = inTime(there(list.byName.get(wanted) ?? []));
  if (exact.length === 1) return { kind: "found", town: asTown(country, exact[0]!) };
  if (exact.length > 1) return answer(exact);

  const every = wanted.split(" ");
  const telling = every.filter((w) => !JOINING.has(w));
  const words = telling.length > 0 ? telling : every;
  const same = new Set<Entry>();
  const like = new Set<Entry>();
  for (const [k, e] of list.names) {
    const have = k.split(" ");
    if (words.every((w) => have.includes(w))) same.add(e);
    else if (k.startsWith(wanted) || wanted.startsWith(`${k} `) || nearly(k, wanted)) like.add(e);
  }
  const close = inTime(there([...same]));
  // "Reggio Calabria" is Reggio di Calabria; "San Pietro" is a dozen places
  if (close.length === 1 && words.length > 1)
    return { kind: "found", town: asTown(country, close[0]!) };
  const rest = inTime(there([...like])).filter((e) => !same.has(e));
  return answer([...[...close].sort((a, b) => a.name.length - b.name.length), ...rest]);
}

/** A place picked from the ones `findTown` offered. */
export function townByCode(country: TownCountry, code: string): Town | null {
  const e = listOf(country).byCode.get(code);
  return e ? asTown(country, e) : null;
}
