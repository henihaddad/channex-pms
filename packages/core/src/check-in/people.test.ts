import { describe, expect, it } from "vitest";
import {
  ageOn,
  checkPeople,
  documentTypesOf,
  headOf,
  homeOf,
  isDni,
  isNie,
  isNif,
  parsePerson,
  plainCapitals,
  realDate,
  sexesOf,
} from "./index.js";
import { complete, guest, stayIn, town } from "./people.fixtures.js";

const asked = (p: ReturnType<typeof guest>, stay = stayIn("siba")) =>
  checkPeople([p], stay)[0]!.asked;
const problems = (p: ReturnType<typeof guest>, stay = stayIn("siba")) =>
  Object.fromEntries(checkPeople([p], stay)[0]!.problems.map((x) => [x.field, x.problem]));

describe("what a guest is asked", () => {
  it("is only a name where no law asks for more", () => {
    expect(asked(guest("a"), stayIn(null))).toEqual(["firstName", "surname"]);
    expect(checkPeople([guest("a")], stayIn(null))[0]!.reported).toBe(false);
  });

  it("starts with the nationality in Portugal, and ends there for the Portuguese", () => {
    expect(asked(guest("a"))).toEqual(["nationality", "firstName", "surname"]);
    const local = checkPeople(
      [guest("a", { nationality: "PT", firstName: "Rita", surname: "Costa" })],
      stayIn("siba"),
    )[0]!;
    expect(local.reported).toBe(false);
    expect(local.problems).toEqual([]);
    expect(asked(guest("a", { nationality: "FR" }))).toContain("documentNumber");
    // nothing SIBA calls optional is asked for
    expect(asked(guest("a", { nationality: "FR" }))).not.toContain("birthPlace");
  });

  it("asks a document only of the head of an Italian party", () => {
    const [head, member] = checkPeople(
      [complete("a", { nationality: "IT", birthCountry: "IT" }), guest("b", { sex: "female" })],
      stayIn("alloggiati"),
    );
    expect(head!.asked).toContain("documentNumber");
    expect(head!.asked).toContain("birthPlace");
    expect(member!.asked).toEqual([
      "nationality",
      "firstName",
      "surname",
      "birthDate",
      "sex",
      "birthCountry",
    ]);
  });

  it("asks who a child belongs to in Spain, and no document of them", () => {
    const people = [
      complete("a"),
      complete("b", { firstName: "Ana" }),
      guest("c", { birthDate: "2015-06-01", nationality: "DE", sex: "female" }),
    ];
    const child = checkPeople(people, stayIn("ses"))[2]!;
    expect(child.child).toBe(true);
    expect(child.asked).toContain("kinship");
    expect(child.asked).toContain("guardianId");
    expect(child.asked).not.toContain("documentNumber");
    // one adult: there is nobody to choose between
    expect(checkPeople([people[0]!, people[2]!], stayIn("ses"))[1]!.asked).not.toContain(
      "guardianId",
    );
  });

  it("asks the second surname and the card's own number only of a Spanish DNI", () => {
    const spanish = complete("a", { nationality: "ES", documentType: "id_card" });
    expect(asked(spanish, stayIn("ses"))).toContain("secondSurname");
    expect(asked(spanish, stayIn("ses"))).toContain("documentSupport");
    const german = complete("a", { documentType: "id_card" });
    expect(asked(german, stayIn("ses"))).not.toContain("documentSupport");
    const resident = complete("a", { documentType: "residence_card" });
    expect(asked(resident, stayIn("ses"))).toContain("documentSupport");
    expect(asked(resident, stayIn("ses"))).not.toContain("secondSurname");
  });

  it("puts a child under fifteen on the adult's form in France", () => {
    const people = [
      complete("a"),
      guest("b", { nationality: "DE", birthDate: "2013-01-01" }),
      guest("c", { nationality: "DE", birthDate: "2011-01-01" }),
    ];
    const [, small, teenager] = checkPeople(people, stayIn("police_form"));
    expect(small!.asked).toEqual(["nationality", "firstName", "surname", "birthDate"]);
    expect(teenager!.asked).toContain("birthPlace");
    expect(teenager!.asked).not.toContain("address");
  });
});

describe("what is wrong with an answer", () => {
  it("finds nothing in a complete one, in any of the four countries", () => {
    for (const authority of ["siba", "ses", "alloggiati", "police_form"] as const)
      expect(problems(complete("a"), stayIn(authority)), authority).toEqual({});
  });

  it("wants the name in the letters of the passport where the file is plain text", () => {
    expect(problems(complete("a", { surname: "Иванов" }))).toEqual({ surname: "latin" });
    expect(problems(complete("a", { surname: "Иванов" }), stayIn("ses"))).toEqual({
      surname: "latin",
    });
    expect(problems(guest("a", { firstName: "محمد", surname: "علي" }), stayIn(null))).toEqual({});
  });

  it("takes a single name where the authority does", () => {
    expect(problems(complete("a", { firstName: null }))).toEqual({});
    expect(problems(complete("a", { firstName: null }), stayIn("ses"))).toEqual({
      firstName: "missing",
    });
  });

  it("checks the letter of a DNI and an NIE", () => {
    const es = (documentNumber: string) =>
      problems(
        complete("a", {
          nationality: "ES",
          documentType: "id_card",
          documentNumber,
          documentSupport: "ABC123456",
          secondSurname: "Ruiz",
        }),
        stayIn("ses"),
      );
    expect(es("12345678-Z")).toEqual({});
    expect(es("12345678-A")).toEqual({ documentNumber: "document" });
    expect(isDni("00000000T")).toBe(true);
    expect(isNie("X1234567L")).toBe(true);
    expect(isNie("X1234567A")).toBe(false);
  });

  it("is content with a phone or an email", () => {
    const es = stayIn("ses");
    expect(problems(complete("a", { email: null }), es)).toEqual({});
    expect(problems(complete("a", { phone: null }), es)).toEqual({});
    expect(problems(complete("a", { phone: null, email: null }), es)).toEqual({ phone: "missing" });
    expect(problems(complete("a", { phone: "call me", email: "x" }), es)).toEqual({
      phone: "phone",
      email: "email",
    });
  });

  it("knows dates that are not there, not yet or not possible", () => {
    expect(problems(complete("a", { birthDate: "2025-02-30" }))).toEqual({ birthDate: "date" });
    expect(problems(complete("a", { birthDate: "2027-02-01" }))).toEqual({ birthDate: "future" });
    expect(problems(complete("a", { birthDate: "1884-03-09" }))).toEqual({ birthDate: "date" });
  });

  it("wants a town it can be sure of where the file needs a code", () => {
    const inMadrid = complete("a", {
      residenceCountry: "ES",
      residenceCity: town("Madird"),
      postalCode: "28001",
    });
    expect(problems(inMadrid, stayIn("ses"))).toEqual({ residenceCity: "town" });
    expect(problems(inMadrid, stayIn("police_form"))).toEqual({});
  });

  it("says when the authority has no code for a country", () => {
    expect(problems(complete("a", { nationality: "JE" }))).toEqual({ nationality: "country" });
    expect(problems(complete("a", { nationality: "JE" }), stayIn("ses"))).toEqual({});
  });
});

describe("the people of a stay", () => {
  it("has the first adult as its head", () => {
    const people = [guest("child", { birthDate: "2020-01-01" }), complete("adult")];
    expect(headOf(people, stayIn("alloggiati"))!.id).toBe("adult");
    expect(headOf([people[0]!], stayIn("alloggiati"))!.id).toBe("child");
    expect(headOf([], stayIn("alloggiati"))).toBeNull();
  });

  it("lives where the first guest lives, unless they say otherwise", () => {
    const head = complete("a");
    const other = guest("b", { residenceCountry: "FR", phone: "+33 6 12 34 56 78" });
    expect(homeOf(other, head).residenceCountry).toBe("DE");
    expect(homeOf({ ...other, sameHome: false }, head).residenceCountry).toBe("FR");
  });

  it("counts years by the calendar", () => {
    expect(ageOn("2008-12-29", "2026-12-29")).toBe(18);
    expect(ageOn("2008-12-30", "2026-12-29")).toBe(17);
    expect(ageOn("2008-02-29", "2026-02-28")).toBe(17);
    expect(ageOn("2008-02-29", "2026-03-01")).toBe(18);
    expect(realDate("2026-02-29")).toBeNull();
  });

  it("offers the choices the authority has", () => {
    expect(sexesOf("alloggiati")).toEqual(["female", "male"]);
    expect(sexesOf("ses")).toContain("other");
    expect(documentTypesOf("alloggiati")).toContain("driving_licence");
    expect(documentTypesOf(null)).toEqual([]);
  });

  it("reads back what was stored, and drops what it does not know", () => {
    const p = complete("a", { birthPlace: town("Roma", "412058091", "RM") });
    expect(parsePerson("a", JSON.parse(JSON.stringify(p)))).toEqual(p);
    const odd = parsePerson("a", { sex: "?", nationality: "Germany", firstName: "  Ana  Rita " });
    expect(odd.sex).toBeNull();
    expect(odd.nationality).toBeNull();
    expect(odd.firstName).toBe("Ana Rita");
    expect(odd.sameHome).toBe(true);
  });
});

describe("spelling", () => {
  it("takes accents off and spells ligatures out", () => {
    expect(plainCapitals("Søren Łukasz Weiß-Æther")).toBe("SOREN LUKASZ WEISS-AETHER");
    expect(plainCapitals("D’Angelo")).toBe("D'ANGELO");
    expect(plainCapitals("Ελένη")).toBeNull();
  });

  it("reads the digits of an Arabic, a Persian and a full-width keyboard", () => {
    const p = parsePerson("a", {
      birthDate: "١٩٨٤-٠٣-٠٩",
      documentNumber: "A۱۲۳",
      phone: "＋３５１ ９１２",
    });
    expect(p).toMatchObject({
      birthDate: "1984-03-09",
      documentNumber: "A123",
      phone: "＋351 912",
    });
  });

  it("checks a Portuguese tax number", () => {
    expect(isNif("123456789")).toBe(true);
    expect(isNif("123456780")).toBe(false);
    expect(isNif("50012")).toBe(false);
  });
});
