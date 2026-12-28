import {
  checkPeople,
  emptyPerson,
  type Authority,
  type PersonField,
  type StayPerson,
} from "@pms/core";

/**
 * What each kind of guest is asked, worked out by the rules of the form itself (spec 10 §10.6a):
 * the host reads it before switching the registration on, and it can never say something else
 * than the form does.
 */
export type AskedKind = "abroad" | "national" | "first" | "other" | "child";
export interface AskedOf {
  kind: AskedKind;
  person: StayPerson;
  fields: readonly PersonField[];
}

const KINDS: Readonly<Record<Authority, readonly AskedKind[]>> = {
  siba: ["abroad", "national"],
  ses: ["first", "other", "child"],
  alloggiati: ["first", "other"],
  police_form: ["abroad", "child", "national"],
};
/** The nationality an authority asks no more than a name of. */
const OWN: Readonly<Partial<Record<Authority, string>>> = { siba: "PT", police_form: "FR" };
const ABROAD = "DE";

export function whoIsAsked(authority: Authority): AskedOf[] {
  const stay = {
    authority,
    arrivalDate: "2027-01-10",
    departureDate: "2027-01-14",
    party: "family" as const,
  };
  const person = (id: string, over: Partial<StayPerson>): StayPerson => ({
    ...emptyPerson(id),
    nationality: ABROAD,
    birthDate: "1990-01-01",
    documentType: "passport",
    ...over,
  });
  const head = person("head", {});
  const one: Readonly<Record<AskedKind, readonly StayPerson[]>> = {
    abroad: [head],
    first: [head],
    national: [person("head", { nationality: OWN[authority] ?? ABROAD })],
    other: [head, person("other", { sameHome: true })],
    child: [head, person("child", { birthDate: "2021-01-01", sameHome: true })],
  };
  return KINDS[authority].map((kind) => {
    const last = checkPeople(one[kind], stay).at(-1)!;
    return { kind, person: last.person, fields: last.asked };
  });
}
