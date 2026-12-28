import { alloggiatiState } from "../countries.js";
import { dayNumber } from "../../shared/local-date.js";
import { documentKey, only } from "../text.js";
import type { Party, RegistrationFile, StayPerson } from "../types.js";

/** One stay in Italy, with everyone who stays. */
export interface AlloggiatiStay {
  arrivalDate: string;
  departureDate: string;
  party: Party;
  people: readonly StayPerson[];
  head: StayPerson;
}

/** The longest stay the form knows; a longer one is reported for thirty days. */
const MAX_DAYS = 30;
const ITALY = "IT";
const date = (iso: string): string => iso.split("-").reverse().join("/");
const pad = (v: string, width: number): string => v.slice(0, width).padEnd(width, " ");
const name = (v: string | null): string => only(v ?? "", /[^A-Z' -]/g);

/** The new Italian identity card has two letters, five digits and two letters. */
function documentCode(p: StayPerson, number: string): string {
  if (p.documentType === "passport") return "PASOR";
  if (p.documentType === "driving_licence") return "PATEN";
  return p.documentCountry === ITALY && /^[A-Z]{2}\d{5}[A-Z]{2}$/.test(number) ? "IDELE" : "IDENT";
}

function row(kind: number, p: StayPerson, stay: AlloggiatiStay): string {
  const nights = Math.max(1, dayNumber(stay.departureDate) - dayNumber(stay.arrivalDate));
  const born = p.birthCountry === ITALY ? p.birthPlace : null;
  const number = documentKey(p.documentNumber ?? "");
  const issued =
    p.documentCountry === ITALY
      ? (p.documentPlace?.code ?? "")
      : (alloggiatiState(p.documentCountry ?? "") ?? "");
  return [
    String(kind),
    date(stay.arrivalDate),
    String(Math.min(MAX_DAYS, nights)).padStart(2, "0"),
    pad(name(p.surname), 50),
    pad(name(p.firstName), 30),
    p.sex === "male" ? "1" : "2",
    date(p.birthDate ?? ""),
    pad(born?.code ?? "", 9),
    pad(born?.province ?? "", 2),
    pad(alloggiatiState(p.birthCountry ?? "") ?? "", 9),
    pad(alloggiatiState(p.nationality ?? "") ?? "", 9),
    ...(kind < 19
      ? [pad(documentCode(p, number), 5), pad(number, 20), pad(issued, 9)]
      : [pad("", 34)]),
  ].join("");
}

/**
 * The text Alloggiati Web takes under "Invio File": 168 characters a guest, the head of a
 * family or group first and the others right after, a line break after every line but the last
 * (https://alloggiatiweb.poliziadistato.it, manual "Invio File"). A single guest is type 16; a
 * family is 17 and 19, a group 18 and 20.
 */
export function alloggiatiFile(stays: readonly AlloggiatiStay[], today: string): RegistrationFile {
  const rows = stays.flatMap((s) => {
    if (s.people.length === 1) return [row(16, s.head, s)];
    const [first, other] = s.party === "family" ? [17, 19] : [18, 20];
    return [
      row(first, s.head, s),
      ...s.people.filter((p) => p !== s.head).map((p) => row(other, p, s)),
    ];
  });
  return {
    name: `alloggiati-${today}.txt`,
    mime: "text/plain; charset=us-ascii",
    body: rows.join("\r\n"),
    people: rows.length,
  };
}
