import { LocalDate } from "../shared/local-date.js";
import { isMailAddress } from "../shared/text.js";
import { isCountry, knownTo } from "./countries.js";
import { isDni, isNie, isSupport } from "./documents.js";
import { documentKey, isLatin, plainCapitals, tidy } from "./text.js";
import {
  DOCUMENT_TYPES,
  KINSHIPS,
  SEXES,
  type Authority,
  type DocumentType,
  type FieldProblem,
  type PersonField,
  type PersonProblem,
  type PersonState,
  type RegistrationStay,
  type Sex,
  type StayPerson,
  type Town,
} from "./types.js";

export const emptyPerson = (id: string): StayPerson => ({
  id,
  firstName: null,
  surname: null,
  secondSurname: null,
  sex: null,
  birthDate: null,
  nationality: null,
  birthCountry: null,
  birthPlace: null,
  documentType: null,
  documentNumber: null,
  documentSupport: null,
  documentCountry: null,
  documentPlace: null,
  sameHome: true,
  residenceCountry: null,
  address: null,
  postalCode: null,
  residenceCity: null,
  phone: null,
  email: null,
  guardianId: null,
  kinship: null,
});

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const MAX_TEXT = 250;
const text = (v: unknown): string | null => {
  const t = typeof v === "string" ? tidy(v).slice(0, MAX_TEXT) : "";
  return t === "" ? null : t;
};
const country = (v: unknown): string | null => (isCountry(v) ? v : null);
const one = <T extends string>(v: unknown, list: readonly T[]): T | null =>
  list.includes(v as T) ? (v as T) : null;
const town = (v: unknown): Town | null => {
  const r = record(v);
  const name = text(r.name);
  return name === null ? null : { name, code: text(r.code), province: text(r.province) };
};

/** A person as stored, or as a form or the API sent them; what cannot be read is left empty. */
export function parsePerson(id: string, raw: unknown): StayPerson {
  const r = record(raw);
  return {
    id,
    firstName: text(r.firstName),
    surname: text(r.surname),
    secondSurname: text(r.secondSurname),
    sex: one(r.sex, SEXES),
    birthDate: text(r.birthDate),
    nationality: country(r.nationality),
    birthCountry: country(r.birthCountry),
    birthPlace: town(r.birthPlace),
    documentType: one(r.documentType, DOCUMENT_TYPES),
    documentNumber: text(r.documentNumber),
    documentSupport: text(r.documentSupport),
    documentCountry: country(r.documentCountry),
    documentPlace: town(r.documentPlace),
    sameHome: r.sameHome !== false,
    residenceCountry: country(r.residenceCountry),
    address: text(r.address),
    postalCode: text(r.postalCode),
    residenceCity: town(r.residenceCity),
    phone: text(r.phone),
    email: text(r.email),
    guardianId: text(r.guardianId),
    kinship: one(r.kinship, KINSHIPS),
  };
}

/** A date that exists, or `null`. */
export function realDate(value: string | null): string | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try {
    return LocalDate.parse(value).toString();
  } catch {
    return null;
  }
}

/** Whole years on a day; someone born on 29 February is a year older on 1 March. */
export function ageOn(birthDate: string, day: string): number {
  const years = Number(day.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return day.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

/** Of age is eighteen in all four countries, counted on the day the stay ends. */
export const ADULT = 18;
/** In France a child under fifteen goes on the form of the adult they are with. */
export const OWN_FORM = 15;

export function isChild(person: StayPerson, stay: RegistrationStay): boolean | null {
  const born = realDate(person.birthDate);
  return born === null ? null : ageOn(born, stay.departureDate) < ADULT;
}

/** The first adult of the list: whose document counts for a family, and who everybody lives with. */
export function headOf(people: readonly StayPerson[], stay: RegistrationStay): StayPerson | null {
  return people.find((p) => isChild(p, stay) !== true) ?? people[0] ?? null;
}

/** Italy's form knows two; elsewhere a passport may say neither. */
export const sexesOf = (authority: Authority | null): readonly Sex[] =>
  authority === "alloggiati" ? ["female", "male"] : SEXES;

export function documentTypesOf(authority: Authority | null): readonly DocumentType[] {
  switch (authority) {
    case "siba":
      return ["passport", "id_card", "other"];
    case "ses":
      return ["id_card", "residence_card", "passport", "other"];
    case "alloggiati":
      return ["id_card", "passport", "driving_licence"];
    default:
      return [];
  }
}

/** Whose people the authority does not hear of: Portugal and France only ask about foreigners. */
const OWN_PEOPLE: Readonly<Partial<Record<Authority, string>>> = { siba: "PT", police_form: "FR" };

/** Whether the authority hears of a person; `null` while their nationality is not known. */
export function isReported(person: StayPerson, authority: Authority | null): boolean | null {
  if (authority === null) return false;
  const own = OWN_PEOPLE[authority];
  if (own === undefined) return true;
  return person.nationality === null ? null : person.nationality !== own;
}

const NAMES = ["firstName", "surname"] as const;
const HOME = ["residenceCountry", "address", "postalCode", "residenceCity"] as const;

/** A Spanish card, whose holder has a second surname and whose own number is asked for. */
const isDniCard = (p: StayPerson): boolean =>
  p.documentType === "id_card" && p.nationality === "ES";

/** What has to be asked of one person, in the order it is asked. */
function askedOf(
  p: StayPerson,
  head: boolean,
  adults: number,
  stay: RegistrationStay,
): readonly PersonField[] {
  const child = isChild(p, stay);
  switch (stay.authority) {
    case null:
      return NAMES;
    case "siba":
      return isReported(p, "siba") === true
        ? [
            "nationality",
            ...NAMES,
            "birthDate",
            "documentType",
            "documentNumber",
            "documentCountry",
            "residenceCountry",
          ]
        : ["nationality", ...NAMES];
    case "police_form": {
      if (isReported(p, "police_form") !== true) return ["nationality", ...NAMES];
      const born = realDate(p.birthDate);
      if (!head && born !== null && ageOn(born, stay.arrivalDate) < OWN_FORM)
        return ["nationality", ...NAMES, "birthDate"];
      return [
        "nationality",
        ...NAMES,
        "birthDate",
        "birthCountry",
        "birthPlace",
        ...(head || !p.sameHome ? ([...HOME, "phone", "email"] as const) : []),
      ];
    }
    case "ses":
      return [
        "nationality",
        ...NAMES,
        "birthDate",
        "sex",
        ...(child === true
          ? [...(adults > 1 ? (["guardianId"] as const) : []), "kinship" as const]
          : [
              "documentType" as const,
              "documentNumber" as const,
              ...(isDniCard(p) || p.documentType === "residence_card"
                ? (["documentSupport"] as const)
                : []),
              ...(isDniCard(p) ? (["secondSurname"] as const) : []),
            ]),
        ...(head || !p.sameHome ? ([...HOME, "phone", "email"] as const) : []),
      ];
    case "alloggiati":
      return [
        "nationality",
        ...NAMES,
        "birthDate",
        "sex",
        "birthCountry",
        ...(p.birthCountry === "IT" ? (["birthPlace"] as const) : []),
        ...(head
          ? ([
              "documentType",
              "documentNumber",
              "documentCountry",
              ...(p.documentCountry === "IT" ? (["documentPlace"] as const) : []),
            ] as const)
          : []),
      ];
  }
}

/** The longest each authority's file can hold. */
const LONGEST: Readonly<Record<Authority, Partial<Record<PersonField, number>>>> = {
  siba: { documentNumber: 16 },
  ses: { documentNumber: 15, firstName: 50, surname: 50, secondSurname: 50, address: 100 },
  alloggiati: { documentNumber: 20 },
  police_form: {},
};

const emailLike = (v: string): boolean => isMailAddress(v) && /[^.]{2}$/.test(v);
const phoneLike = (v: string): boolean => {
  const digits = v.replace(/\D/g, "").length;
  return /^\+?[\d\s()./-]+$/.test(v) && digits >= 6 && digits <= 15;
};

function townProblem(value: Town | null, coded: boolean): PersonProblem | null {
  if (value === null) return "missing";
  return coded && value.code === null ? "town" : null;
}

function problemWith(
  field: PersonField,
  p: StayPerson,
  stay: RegistrationStay,
  adults: readonly StayPerson[],
): PersonProblem | null {
  const { authority } = stay;
  switch (field) {
    case "firstName":
    case "surname":
    case "secondSurname": {
      const v = p[field];
      if (v === null) {
        // some passports show a single name; Portugal's form says to write it as the surname
        const single =
          field === "firstName" &&
          p.surname !== null &&
          authority !== "ses" &&
          authority !== "alloggiati";
        return single ? null : "missing";
      }
      if (/\d/.test(v)) return "latin";
      if (authority === "siba" || authority === "alloggiati") {
        if (plainCapitals(v) === null) return "latin";
      } else if (authority !== null && !isLatin(v)) return "latin";
      return v.length > (LONGEST[authority ?? "police_form"][field] ?? MAX_TEXT)
        ? "too_long"
        : null;
    }
    case "birthDate": {
      if (p.birthDate === null) return "missing";
      const born = realDate(p.birthDate);
      if (born === null || ageOn(born, stay.arrivalDate) > 120) return "date";
      return born > stay.arrivalDate ? "future" : null;
    }
    case "nationality":
    case "birthCountry":
    case "documentCountry":
    case "residenceCountry": {
      const v = p[field];
      return v === null ? "missing" : knownTo(authority, v) ? null : "country";
    }
    case "birthPlace":
      return townProblem(p.birthPlace, authority === "alloggiati");
    case "documentPlace":
      return townProblem(p.documentPlace, true);
    case "residenceCity":
      return townProblem(p.residenceCity, authority === "ses" && p.residenceCountry === "ES");
    case "sex":
      return p.sex === null || !sexesOf(authority).includes(p.sex) ? "missing" : null;
    case "documentType":
      return p.documentType === null || !documentTypesOf(authority).includes(p.documentType)
        ? "missing"
        : null;
    case "documentNumber": {
      if (p.documentNumber === null) return "missing";
      const key = documentKey(p.documentNumber);
      if (key === "") return "latin";
      if (key.length > (LONGEST[authority ?? "police_form"].documentNumber ?? 20))
        return "too_long";
      if (authority === "ses" && isDniCard(p) && !isDni(key)) return "document";
      if (authority === "ses" && p.documentType === "residence_card" && !isNie(key))
        return "document";
      return null;
    }
    case "documentSupport":
      return p.documentSupport === null
        ? "missing"
        : isSupport(p.documentSupport)
          ? null
          : "support";
    case "address":
      return p.address === null
        ? "missing"
        : p.address.length > (LONGEST[authority ?? "police_form"].address ?? MAX_TEXT)
          ? "too_long"
          : null;
    case "postalCode":
      return p.postalCode === null ? "missing" : p.postalCode.length > 20 ? "too_long" : null;
    case "phone":
      // one of the two is enough
      if (p.phone === null) return p.email === null ? "missing" : null;
      return phoneLike(p.phone) ? null : "phone";
    case "email":
      return p.email !== null && !emailLike(p.email) ? "email" : null;
    case "guardianId":
      // nobody chosen means the first adult
      return p.guardianId === null || adults.some((a) => a.id === p.guardianId) ? null : "guardian";
    case "kinship":
      return p.kinship === null ? "missing" : null;
  }
}

/** Everyone of a stay: what is asked of each, and what is still missing or cannot be right. */
export function checkPeople(people: readonly StayPerson[], stay: RegistrationStay): PersonState[] {
  const first = headOf(people, stay);
  const adults = people.filter((p) => isChild(p, stay) !== true);
  return people.map((person) => {
    const head = person === first;
    const asked = askedOf(person, head, adults.length, stay);
    const problems: FieldProblem[] = [];
    for (const field of asked) {
      const problem = problemWith(field, person, stay, adults);
      if (problem !== null) problems.push({ field, problem });
    }
    return {
      person,
      head,
      child: isChild(person, stay),
      reported: isReported(person, stay.authority),
      asked,
      problems,
    };
  });
}

/** Where somebody lives and how they are reached, the first guest's where they said "the same". */
export function homeOf(
  person: StayPerson,
  head: StayPerson,
): Pick<
  StayPerson,
  "residenceCountry" | "address" | "postalCode" | "residenceCity" | "phone" | "email"
> {
  const from = person.sameHome && person !== head ? head : person;
  return {
    residenceCountry: from.residenceCountry,
    address: from.address,
    postalCode: from.postalCode,
    residenceCity: from.residenceCity,
    phone: from.phone,
    email: from.email,
  };
}
