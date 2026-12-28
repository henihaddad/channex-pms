import { isMailAddress } from "../shared/text.js";
import { isNif } from "./documents.js";
import type { Authority } from "./types.js";

/** What the authority calls the listing: from the letter or the page the host got on registering. */
export interface Establishment {
  /** Portugal: the tax number and the number SIBA gave the unit. */
  nif: string;
  unit: string;
  /** Portugal: what the first line of the file says of the unit. */
  name: string;
  address: string;
  locality: string;
  /** `1100-001` */
  postalCode: string;
  phone: string;
  contact: string;
  email: string;
  /** Portugal: the number of the last file another program sent for the unit, if one did. */
  lastFile: string;
  /** Spain: the code SES.HOSPEDAJES gave the listing. */
  code: string;
}
export type EstablishmentField = keyof Establishment;

export const EMPTY_ESTABLISHMENT: Establishment = {
  nif: "",
  unit: "",
  name: "",
  address: "",
  locality: "",
  postalCode: "",
  phone: "",
  contact: "",
  email: "",
  lastFile: "",
  code: "",
};

const FIELDS: Readonly<Record<Authority, readonly EstablishmentField[]>> = {
  siba: [
    "nif",
    "unit",
    "name",
    "address",
    "locality",
    "postalCode",
    "phone",
    "contact",
    "email",
    "lastFile",
  ],
  ses: ["code"],
  alloggiati: [],
  police_form: [],
};
/** What a file needs to know about the listing; Italy's says nothing about it, France has none. */
export const establishmentFields = (authority: Authority): readonly EstablishmentField[] =>
  FIELDS[authority];

export function parseEstablishment(raw: unknown): Establishment {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const out = { ...EMPTY_ESTABLISHMENT };
  for (const k of Object.keys(out) as EstablishmentField[]) {
    const v = r[k];
    if (typeof v === "string") out[k] = v.trim().slice(0, 140);
  }
  return out;
}

const VALID: Readonly<Record<EstablishmentField, (v: string) => boolean>> = {
  nif: isNif,
  unit: (v) => /^\d{1,4}$/.test(v),
  name: (v) => v !== "",
  address: (v) => v !== "",
  locality: (v) => v !== "",
  postalCode: (v) => /^\d{4}-\d{3}$/.test(v),
  phone: (v) => /^\d{9,10}$/.test(v.replace(/\D/g, "").replace(/^(00)?351(?=\d{9}$)/, "")),
  contact: (v) => v !== "",
  email: (v) => isMailAddress(v) && !v.includes("|"),
  lastFile: (v) => /^\d{0,5}$/.test(v),
  code: (v) => /^[A-Za-z0-9]{1,10}$/.test(v),
};

/**
 * What goes into one file: SIBA's is about a unit, which may be several listings, and Spain's
 * about one establishment; in Italy each listing is sent on its own. `null` where nothing is sent
 * or the listing does not have its numbers yet.
 */
export function unitOf(
  authority: Authority,
  propertyId: string,
  e: Establishment | undefined,
): string | null {
  if (authority === "police_form") return null;
  if (authority === "alloggiati") return `alloggiati:${propertyId}`;
  if (!e || establishmentProblems(authority, e).length > 0) return null;
  return authority === "siba" ? `siba:${e.nif}:${Number(e.unit)}` : `ses:${e.code.toUpperCase()}`;
}

/** The fields a file cannot be made without, or that cannot be what the authority gave out. */
export const establishmentProblems = (
  authority: Authority,
  e: Establishment,
): readonly EstablishmentField[] => FIELDS[authority].filter((f) => !VALID[f](e[f]));
