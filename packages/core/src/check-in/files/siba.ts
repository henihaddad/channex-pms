import { sibaCountry } from "../countries.js";
import type { Establishment } from "../establishment.js";
import { documentKey, only } from "../text.js";
import type { DocumentType, RegistrationFile, StayPerson } from "../types.js";

/** One foreign guest of a stay in Portugal. */
export interface SibaGuest {
  person: StayPerson;
  arrivalDate: string;
  departureDate: string;
}

const TYPES: Readonly<Partial<Record<DocumentType, string>>> = { id_card: "B", passport: "P" };
const compact = (iso: string): string => iso.replaceAll("-", "");
/** "Alfabético Nome": capitals, apostrophe, hyphen and space. */
const name = (v: string | null): string =>
  only(v ?? "", /[^A-Z' -]/g)
    .slice(0, 40)
    .trim();
/** "Alfabético Limitado": the same, and quotes, commas and full stops; no digits. */
const words = (v: string, max: number): string =>
  only(v, /[^A-Z',." -]/g)
    .slice(0, max)
    .trim();
const digits = (v: string): string => v.replace(/\D/g, "").replace(/^(00)?351(?=\d{9}$)/, "");

/**
 * The file SIBA takes through "Carregamento de Ficheiros": one line about the unit, one per
 * guest, one that counts them, every field closed by a pipe
 * (https://siba.ssi.gov.pt/ajuda/modos-de-envio/, `BA03`). Arrival and departure go together,
 * as SIBA suggests (https://siba.ssi.gov.pt/ajuda/perguntas-tecnicas/, P17). `serial` counts the
 * unit's files.
 */
export function sibaFile(
  unit: Establishment,
  guests: readonly SibaGuest[],
  serial: number,
  today: string,
): RegistrationFile {
  const number = String(serial).padStart(5, "0");
  const line = (fields: readonly string[]): string => fields.map((f) => `${f}|`).join("");
  const [post = "", zone = ""] = unit.postalCode.split("-");
  const lines = [
    line([
      "0",
      "BA03",
      unit.nif,
      unit.unit,
      words(unit.name, 40),
      words(unit.address, 40),
      words(unit.locality, 30),
      post,
      zone,
      digits(unit.phone),
      "",
      words(unit.contact, 40),
      unit.email.toUpperCase(),
    ]),
    ...guests.map(({ person: p, arrivalDate, departureDate }) =>
      line([
        "1",
        name(p.surname ?? p.firstName),
        p.surname === null ? "" : name(p.firstName),
        sibaCountry(p.nationality ?? "") ?? "",
        "",
        compact(p.birthDate ?? ""),
        documentKey(p.documentNumber ?? ""),
        TYPES[p.documentType ?? "other"] ?? "O",
        sibaCountry(p.documentCountry ?? "") ?? "",
        sibaCountry(p.residenceCountry ?? "") ?? "",
        "",
        compact(arrivalDate),
        compact(departureDate),
      ]),
    ),
    line(["9", String(guests.length + 2).padStart(5, "0"), compact(today), number]),
  ];
  return {
    name: `${unit.nif}${unit.unit}${number}.DAT`,
    mime: "text/plain; charset=us-ascii",
    body: lines.join("\r\n"),
    people: guests.length,
  };
}
