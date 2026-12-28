/**
 * Online check-in and guest registration (spec 10 §10.6a). What a guest answers before
 * arriving, what the law of the listing's country makes the host ask of them, and the file
 * the authority takes. Pure: the same functions say what is missing to the guest's page, to
 * the check-in board and to the writer of the file.
 */

/**
 * Who hears of a stay, by the listing's country:
 *
 * - `siba`: Portugal. Foreign guests of any age, within three working days.
 * - `ses`: Spain, SES.HOSPEDAJES. Everyone, within 24 hours of the start of the stay.
 * - `alloggiati`: Italy, Alloggiati Web. Everyone, within 24 hours of arriving, six for one night.
 * - `police_form`: France. Foreign guests sign a form, the host keeps it for six months.
 */
export const AUTHORITIES = ["siba", "ses", "alloggiati", "police_form"] as const;
export type Authority = (typeof AUTHORITIES)[number];

export const SEXES = ["female", "male", "other"] as const;
export type Sex = (typeof SEXES)[number];

export const DOCUMENT_TYPES = [
  "id_card",
  "passport",
  "residence_card",
  "driving_licence",
  "other",
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** What the adult is to the child. */
export const KINSHIPS = [
  "parent",
  "grandparent",
  "sibling",
  "uncle_aunt",
  "guardian",
  "other",
] as const;
export type Kinship = (typeof KINSHIPS)[number];

/** How several people belong together; Italy's form tells a family from a group. */
export const PARTIES = ["family", "group"] as const;
export type Party = (typeof PARTIES)[number];

/** A town as the guest wrote it, with the authority's own code once it has been recognised. */
export interface Town {
  name: string;
  code: string | null;
  /** The Italian province, as on a number plate. */
  province: string | null;
}

/** One guest. Everything is optional: how much is needed depends on the country and the person. */
export interface StayPerson {
  id: string;
  firstName: string | null;
  surname: string | null;
  secondSurname: string | null;
  sex: Sex | null;
  birthDate: string | null;
  /** Countries are ISO 3166-1 alpha-2. */
  nationality: string | null;
  birthCountry: string | null;
  birthPlace: Town | null;
  documentType: DocumentType | null;
  documentNumber: string | null;
  /** The card's own number, next to the holder's, on Spanish cards. */
  documentSupport: string | null;
  documentCountry: string | null;
  documentPlace: Town | null;
  /** Lives at the first guest's address and is reached through them. */
  sameHome: boolean;
  residenceCountry: string | null;
  address: string | null;
  postalCode: string | null;
  residenceCity: Town | null;
  phone: string | null;
  email: string | null;
  /** The adult a child travels with (`null`: the first one), and what they are to the child. */
  guardianId: string | null;
  kinship: Kinship | null;
}

/** The questions, in the order they are asked. */
export const PERSON_FIELDS = [
  "nationality",
  "firstName",
  "surname",
  "birthDate",
  "sex",
  "birthCountry",
  "birthPlace",
  "documentType",
  "documentNumber",
  "documentSupport",
  "secondSurname",
  "documentCountry",
  "documentPlace",
  "guardianId",
  "kinship",
  "residenceCountry",
  "address",
  "postalCode",
  "residenceCity",
  "phone",
  "email",
] as const;
export type PersonField = (typeof PERSON_FIELDS)[number];

export type PersonProblem =
  | "missing"
  /** Written in letters the authority's file cannot hold. */
  | "latin"
  | "too_long"
  | "date"
  | "future"
  /** Not a country the authority has a code for. */
  | "country"
  /** The check letter does not fit the number. */
  | "document"
  | "support"
  /** A town of that country nobody could be sure of. */
  | "town"
  | "phone"
  | "email"
  /** The adult is not one of the adults of the stay. */
  | "guardian";

export interface FieldProblem {
  field: PersonField;
  problem: PersonProblem;
}

/** The stay the people belong to, as far as the rules need it. */
export interface RegistrationStay {
  authority: Authority | null;
  arrivalDate: string;
  departureDate: string;
  party: Party;
}

export interface PersonState {
  person: StayPerson;
  /** By the date of birth; `null` until it is known. */
  child: boolean | null;
  head: boolean;
  /** Whether the authority hears of this person; `null` until the nationality says so. */
  reported: boolean | null;
  asked: readonly PersonField[];
  problems: readonly FieldProblem[];
}

/** A file for an authority's own upload page. */
export interface RegistrationFile {
  name: string;
  /** ASCII for Portugal and Italy, UTF-8 for Spain. */
  mime: string;
  body: string;
  people: number;
}
