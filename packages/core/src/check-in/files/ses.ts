import { alpha3 } from "../countries.js";
import { dniKey } from "../documents.js";
import { homeOf } from "../people.js";
import { documentKey, tidy } from "../text.js";
import type { Kinship, RegistrationFile, Sex, StayPerson } from "../types.js";

/** How the stay is paid, in the ministry's words (table "Tipos de pago"). */
export type SesPayment = "PLATF" | "TARJT" | "TRANS" | "EFECT" | "DESTI" | "OTRO";

/** One stay in Spain, with everyone who stays. */
export interface SesStay {
  reference: string;
  /** The day the booking was made. */
  bookedOn: string;
  arrivalDate: string;
  /** Property-local `HH:MM`. */
  arrivalTime: string;
  departureDate: string;
  departureTime: string;
  rooms: number;
  payment: SesPayment;
  people: readonly StayPerson[];
  head: StayPerson;
  /** Those who are not of age. */
  children: ReadonlySet<string>;
}

const SEX: Readonly<Record<Sex, string>> = { female: "M", male: "H", other: "O" };
/** What the adult is to the child, and what the child is to the adult. */
const KIN: Readonly<Record<Kinship, readonly [adult: string, child: string]>> = {
  parent: ["PM", "HJ"],
  grandparent: ["AB", "NI"],
  sibling: ["HR", "HR"],
  uncle_aunt: ["TI", "SB"],
  guardian: ["TU", "OT"],
  other: ["OT", "OT"],
};

const escaped = (v: string): string =>
  tidy(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type Tag = readonly [name: string, value: string | null | readonly Tag[]];
/** Elements in the order the schema wants them; the empty ones are left out. */
function xml(tags: readonly Tag[], depth: number): string {
  const pad = "  ".repeat(depth);
  return tags
    .filter(([, v]) => v !== null && v !== "")
    .map(([tag, v]) =>
      typeof v === "string"
        ? `${pad}<${tag}>${escaped(v)}</${tag}>\n`
        : `${pad}<${tag}>\n${xml(v ?? [], depth + 1)}${pad}</${tag}>\n`,
    )
    .join("");
}

function document(p: StayPerson): [type: string, number: string] {
  const key = documentKey(p.documentNumber ?? "");
  if (p.documentType === "id_card" && p.nationality === "ES") return ["NIF", dniKey(key)];
  if (p.documentType === "residence_card") return ["NIE", key];
  return [p.documentType === "passport" ? "PAS" : "OTRO", key];
}

function person(p: StayPerson, stay: SesStay): Tag {
  const child = stay.children.has(p.id);
  const home = homeOf(p, stay.head);
  const spain = home.residenceCountry === "ES";
  const guardianOf = stay.people.find(
    (x) => stay.children.has(x.id) && (x.guardianId ?? stay.head.id) === p.id,
  );
  const kin = child ? p.kinship : (guardianOf?.kinship ?? null);
  const [type, number] = child ? [null, null] : document(p);
  const card = type === "NIF" || type === "NIE";
  return [
    "persona",
    [
      ["rol", "VI"],
      ["nombre", tidy(p.firstName ?? "").slice(0, 50)],
      ["apellido1", tidy(p.surname ?? "").slice(0, 50)],
      ["apellido2", tidy(p.secondSurname ?? "").slice(0, 50)],
      ["tipoDocumento", type],
      ["numeroDocumento", number],
      ["soporteDocumento", card ? documentKey(p.documentSupport ?? "") : null],
      ["fechaNacimiento", p.birthDate],
      ["nacionalidad", alpha3(p.nationality ?? "")],
      ["sexo", p.sex === null ? null : SEX[p.sex]],
      [
        "direccion",
        [
          ["direccion", (home.address ?? "").slice(0, 100)],
          ["codigoMunicipio", spain ? (home.residenceCity?.code ?? null) : null],
          ["nombreMunicipio", spain ? null : (home.residenceCity?.name ?? "").slice(0, 100)],
          ["codigoPostal", home.postalCode],
          ["pais", alpha3(home.residenceCountry ?? "")],
        ],
      ],
      ["telefono", (home.phone ?? "").replace(/[^\d+]/g, "").slice(0, 20)],
      ["correo", home.email],
      ["parentesco", kin === null ? null : KIN[kin][child ? 1 : 0]],
    ],
  ];
}

/**
 * The file SES.HOSPEDAJES takes under "Alta masiva de comunicaciones", type "Partes de
 * viajeros": one `comunicacion` a stay, everything in the order of the ministry's template
 * (Instrucciones para el alta masiva de comunicaciones 1.1.1, §3 and §7; the root and its
 * namespace as in Servicio de Comunicación 3.1.2, Anexo I). A child says what it is to the
 * adult, as in the ministry's example, and the adult what they are to the child, as its table
 * asks for.
 */
export function sesFile(code: string, stays: readonly SesStay[], today: string): RegistrationFile {
  const body = xml(
    [
      [
        "solicitud",
        [
          ["codigoEstablecimiento", code],
          ...stays.map((s): Tag => [
            "comunicacion",
            [
              [
                "contrato",
                [
                  ["referencia", tidy(s.reference).slice(0, 50)],
                  ["fechaContrato", s.bookedOn],
                  ["fechaEntrada", `${s.arrivalDate}T${s.arrivalTime}:00`],
                  ["fechaSalida", `${s.departureDate}T${s.departureTime}:00`],
                  ["numPersonas", String(s.people.length)],
                  ["numHabitaciones", s.rooms > 0 ? String(s.rooms) : null],
                  ["pago", [["tipoPago", s.payment]]],
                ],
              ],
              ...s.people.map((p) => person(p, s)),
            ],
          ]),
        ],
      ],
    ],
    1,
  );
  return {
    name: `partes-${code}-${today}.xml`,
    mime: "application/xml; charset=utf-8",
    body:
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      `<alt:peticion xmlns:alt="http://www.neg.hospedajes.mir.es/altaParteHospedaje">\n${body}</alt:peticion>\n`,
    people: stays.reduce((n, s) => n + s.people.length, 0),
  };
}
