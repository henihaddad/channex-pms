import type {
  Authority,
  CheckInStep,
  FieldProblem,
  PersonField,
  PersonState,
  StayPerson,
} from "@pms/core";

/**
 * The words of the online check-in (spec 10 §10.6a), once for the guest's form, the check-in
 * board, the reservation and the printed sheets.
 */
export type SayCheckIn = (key: string, values?: Record<string, string | number>) => string;

/** A document as its holder calls it: a Spaniard's card is a DNI, to everybody else it is not. */
export function documentLabel(
  type: NonNullable<StayPerson["documentType"]>,
  nationality: string | null,
  t: SayCheckIn,
): string {
  return t(type === "id_card" && nationality === "ES" ? "documents.dni" : `documents.${type}`);
}

/** The question, in the words of the document this person travels with. */
export function fieldLabel(field: PersonField, person: StayPerson, t: SayCheckIn): string {
  if (field === "documentNumber") {
    if (person.documentType === "passport") return t("fields.passportNumber");
    if (person.documentType === "residence_card") return t("fields.nieNumber");
    if (person.documentType === "id_card" && person.nationality === "ES")
      return t("fields.dniNumber");
  }
  return t(`fields.${field}`);
}

/** What to do about an answer, next to the question. */
export const problemText = (p: FieldProblem, t: SayCheckIn): string => {
  if (p.problem === "missing")
    return t(CHOSEN.has(p.field) ? "problems.choose" : "problems.missing");
  return t(`problems.${p.problem}`);
};
const CHOSEN: ReadonlySet<PersonField> = new Set([
  "nationality",
  "sex",
  "birthCountry",
  "documentType",
  "documentCountry",
  "guardianId",
  "kinship",
  "residenceCountry",
]);

/** "Marta Reis", or "Guest 2" as long as nobody has named them. */
export const personName = (
  p: Pick<StayPerson, "firstName" | "surname"> | null,
  n: number,
  t: SayCheckIn,
): string => [p?.firstName, p?.surname].filter(Boolean).join(" ") || t("guestN", { n });

/** "Passport number, town of birth": what the team can ask a guest about in a message. */
export const missingOf = (s: PersonState, t: SayCheckIn): string[] =>
  s.problems.map((p) => {
    const label = fieldLabel(p.field, s.person, t);
    return p.problem === "missing" ? label : t("wrong", { field: label });
  });

/** Labels start with a capital; further into a list only names and abbreviations keep it. */
export const listed = (labels: readonly string[], comma: string): string =>
  labels
    .map((l, i) => (i > 0 && /^\p{Lu}\p{Ll}/u.test(l) ? l[0]!.toLowerCase() + l.slice(1) : l))
    .join(comma);

/** The names of the authorities are the same in every language. */
export const AUTHORITY_NAMES: Readonly<Record<Authority, string>> = {
  siba: "SIBA",
  ses: "SES.HOSPEDAJES",
  alloggiati: "Alloggiati Web",
  police_form: "Fiche individuelle de police",
};

export const stepLabel = (step: CheckInStep, t: SayCheckIn): string => t(`steps.${step}`);
