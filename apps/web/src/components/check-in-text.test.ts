import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import {
  AUTHORITIES,
  checkPeople,
  DOCUMENT_TYPES,
  emptyPerson,
  PERSON_FIELDS,
  type Authority,
  type PersonProblem,
  type StayPerson,
} from "@pms/core";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import { dueText, missingText, whenText, type SayDesk } from "./check-in-desk-text";
import {
  documentLabel,
  fieldLabel,
  listed,
  missingOf,
  personName,
  problemText,
  type SayCheckIn,
} from "./check-in-text";
import { SHEET_WORDS } from "./sheet-words";
import { whoIsAsked } from "./who-is-asked";

const LOCALES = ["en", "fr", "ar"] as const;
type Locale = (typeof LOCALES)[number];
const words = (locale: Locale, namespace: "checkIn" | "checkInDesk") =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace,
    onError: (e) => {
      throw e;
    },
  });
const say = (l: Locale) => words(l, "checkIn") as unknown as SayCheckIn;
const desk = (l: Locale) => words(l, "checkInDesk") as unknown as SayDesk;

/** Every way an answer can be wrong: the type makes sure that none is left out. */
const PROBLEMS = Object.keys({
  missing: 0,
  latin: 0,
  too_long: 0,
  date: 0,
  future: 0,
  country: 0,
  document: 0,
  support: 0,
  town: 0,
  phone: 0,
  email: 0,
  guardian: 0,
} satisfies Record<PersonProblem, 0>) as PersonProblem[];

const person = (over: Partial<StayPerson> = {}): StayPerson => ({
  ...emptyPerson("11111111-1111-4111-8111-111111111111"),
  ...over,
});
const stay = (authority: Authority) => ({
  authority,
  arrivalDate: "2026-10-10",
  departureDate: "2026-10-14",
  party: "family" as const,
});

describe("the words of the online check-in", () => {
  it("every question, document and problem has a name in every language", () => {
    for (const l of LOCALES) {
      const t = say(l);
      for (const field of PERSON_FIELDS) {
        for (const documentType of [...DOCUMENT_TYPES, null])
          for (const nationality of ["ES", "DE", null])
            expect(fieldLabel(field, person({ documentType, nationality }), t)).not.toBe("");
        for (const problem of PROBLEMS) expect(problemText({ field, problem }, t)).not.toBe("");
      }
      for (const type of DOCUMENT_TYPES)
        expect(documentLabel(type, "ES", t) && documentLabel(type, "DE", t)).not.toBe("");
    }
  });

  it("calls a document what its holder calls it", () => {
    const t = say("en");
    expect(documentLabel("id_card", "ES", t)).toBe("DNI");
    expect(documentLabel("id_card", "DE", t)).not.toBe("DNI");
    const label = (over: Partial<StayPerson>) => fieldLabel("documentNumber", person(over), t);
    expect(label({ documentType: "passport" })).toBe("Passport number");
    expect(label({ documentType: "id_card", nationality: "ES" })).toMatch(/DNI/);
    expect(label({ documentType: "residence_card" })).toMatch(/NIE/);
  });

  it("counts guests nobody has named, and lists what is missing without the answers", () => {
    const t = say("en");
    expect(personName(null, 2, t)).toBe("Guest 2");
    expect(personName({ firstName: "Marta", surname: "Reis" }, 1, t)).toBe("Marta Reis");
    const [state] = checkPeople(
      [
        person({
          nationality: "DE",
          firstName: "Jonas",
          surname: "Weber",
          birthDate: "1990-02-30",
          documentType: "passport",
          documentNumber: "C01X0006H",
        }),
      ],
      stay("siba"),
    );
    const missing = missingOf(state!, t);
    expect(missing).toContain("Country of residence");
    expect(missing.join(" ")).not.toContain("C01X0006H");
    expect(missing.some((m) => /birth/i.test(m))).toBe(true);
  });

  it("writes a list with one capital, but leaves abbreviations alone", () => {
    expect(listed(["First name", "Date of birth", "DNI number"], ", ")).toBe(
      "First name, date of birth, DNI number",
    );
    expect(listed([], ", ")).toBe("");
    expect(missingText(["Nationality", "First name"], desk("en"))).toBe("Nationality, first name");
    expect(
      missingText(["Nationality", "First name", "Last name", "Document", "Town"], desk("en")),
    ).toBe("Nationality, first name, last name and 2 more");
  });
});

describe("days and deadlines on the host's board", () => {
  const LISBON = "Europe/Lisbon";
  it("says today and yesterday where the listing is, not where the server is", () => {
    const t = desk("en");
    const now = "2026-07-01T23:30:00Z"; // half past midnight on 2 July in Lisbon
    expect(whenText("2026-07-01T23:05:00Z", now, LISBON, t, "en")).toBe("today, 00:05");
    expect(whenText("2026-07-01T14:02:00Z", now, LISBON, t, "en")).toBe("yesterday, 15:02");
    expect(whenText("2026-06-29T14:02:00Z", now, LISBON, t, "en")).toBe("Mon 29 Jun, 15:02");
  });

  it("calls a deadline at midnight by the day that ends", () => {
    const t = desk("en");
    // the third working day ends with 30 December, which is 31 December 00:00
    expect(dueText("2026-12-31T00:00:00Z", LISBON, t, "en")).toBe("Wed 30 Dec");
    expect(dueText("2026-12-30T14:30:00Z", LISBON, t, "en")).toBe("Wed 30 Dec, 14:30");
  });
});

describe("what the host is told a guest will be asked", () => {
  it("follows the form: a national gives a name, nobody is asked for a photo", () => {
    for (const authority of AUTHORITIES) {
      const kinds = whoIsAsked(authority);
      expect(kinds.length).toBeGreaterThan(1);
      for (const k of kinds) {
        expect(k.fields.length).toBeGreaterThan(0);
        expect(new Set(k.fields).size).toBe(k.fields.length);
      }
    }
    const siba = new Map(whoIsAsked("siba").map((k) => [k.kind, k.fields]));
    expect(siba.get("national")).toEqual(["nationality", "firstName", "surname"]);
    expect(siba.get("abroad")).toContain("documentNumber");
    // a second traveller in Italy gives no document
    const italy = new Map(whoIsAsked("alloggiati").map((k) => [k.kind, k.fields]));
    expect(italy.get("first")).toContain("documentNumber");
    expect(italy.get("other")).not.toContain("documentNumber");
  });

  it("every authority's printed sheet names every question in its own language", () => {
    for (const authority of AUTHORITIES)
      for (const field of PERSON_FIELDS)
        expect(SHEET_WORDS[authority].fields[field], `${authority} ${field}`).toBeTruthy();
  });
});
