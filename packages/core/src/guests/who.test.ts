import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  isLentAddress,
  isLentNumber,
  likeness,
  mailbox,
  maybeSameGuest,
  nameKey,
  nameWords,
  phoneEnd,
  recognise,
  sameName,
  type KnownGuest,
} from "./who.js";

const guest = (name: string, surname = "", over: Partial<KnownGuest> = {}): KnownGuest => ({
  name,
  surname,
  ...over,
});
const same = (a: string, b: string) => sameName(nameWords(a), nameWords(b));

/** Surnames and given names that share no word and no first letter. */
const GIVEN = ["Jürgen", "Ana Sofía", "Łukasz", "François", "Marie-Claire", "Øyvind", "Zoë"];
const FAMILY = ["Müller", "O’Brien", "García López", "Strauß", "Peña", "Quintão", "de Vries"];
const person = fc.record({ name: fc.constantFrom(...GIVEN), surname: fc.constantFrom(...FAMILY) });

/** The same name, as another channel writes it. */
const written = (p: { name: string; surname: string }, how: number): [string, string] => {
  const plain = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "");
  const ways: Array<[string, string]> = [
    [p.name.toUpperCase(), p.surname.toUpperCase()],
    [plain(p.name), plain(p.surname)],
    [p.surname, p.name],
    [`Mr. ${p.name}`, p.surname],
    [p.name.replace("ü", "ue").replace("ö", "oe"), p.surname.replace("ü", "ue").replace("ß", "ss")],
    [` ${p.name.replace("-", " ")} `, p.surname.replace("’", "'")],
  ];
  return ways[how % ways.length]!;
};

describe("a name on two channels", () => {
  it("is the same person's whatever happened to accents, capitals and order", () => {
    fc.assert(
      fc.property(person, fc.nat(5), (p, how) => {
        const [name, surname] = written(p, how);
        expect(same(`${p.name} ${p.surname}`, `${name} ${surname}`)).toBe(true);
        // and it is found by the key that stands in the database
        if (how !== 2) expect(nameKey(name, surname)).toBe(nameKey(p.name, p.surname));
      }),
    );
  });

  it("is another person's as soon as one word says so", () => {
    fc.assert(
      fc.property(person, person, (a, b) => {
        fc.pre(a.surname !== b.surname || a.name !== b.name);
        expect(same(`${a.name} ${a.surname}`, `${b.name} ${b.surname}`)).toBe(false);
      }),
    );
  });

  it("may be cut short, or hold an initial, and says nothing when it is missing", () => {
    expect(same("Maria Garcia", "Maria Fernanda García López")).toBe(true);
    expect(same("J. Smith", "John Smith")).toBe(true);
    expect(same("John A Smith", "John Smith")).toBe(true);
    expect(same("Smith", "John Smith")).toBe(true);
    expect(same("", "John Smith")).toBe(true);
    expect(same("Jane Smith", "John Smith")).toBe(false);
    expect(same("Jon Smith", "John Smith")).toBe(false);
    expect(same("Ali Ali", "Ali Hassan")).toBe(false);
    expect(same("John A Smith", "John B Smith")).toBe(false);
    expect(same("محمد الأمين", "محمّد الأمين")).toBe(true);
    expect(same("Miss Smith", "Jane Smith")).toBe(true);
    expect(same("Michael Herr", "Michael Jones")).toBe(false);
    expect(same("Haakon Aas", "Håkon Ås")).toBe(true);
  });

  it("does not depend on the small words between the names", () => {
    expect(same("Ana da Silva", "Ana Maria Silva")).toBe(true);
    expect(same("Vincent van Gogh", "Gogh Vincent Willem")).toBe(true);
    expect(nameKey("Ana", "da Silva")).toBe(nameKey("Ana", "Silva"));
    expect(nameKey("Jan", "van der Berg")).toBe("berg jan");
    // where one of them is the name, it is one like any other
    expect(same("Le Van An", "Tran Van An")).toBe(false);
    expect(same("Jan Ten", "Jan Den")).toBe(false);
    expect(nameKey("Jan", "Den")).toBe("den jan");
  });

  it("has a key when it is a full name, and none otherwise", () => {
    expect(nameKey("Maria Fernanda", "García López")).toBe("garcia maria");
    expect(nameKey("García", "Maria")).toBe("garcia maria");
    // everything in one field, as some channels send it
    expect(nameKey("Maria Fernanda García", "")).toBe("garcia maria");
    expect(nameKey("Maria", ".")).toBeNull();
    expect(nameKey("M", "García")).toBeNull();
    expect(nameKey("Mr.", "García")).toBeNull();
    expect(nameKey("Mr.", "Maria García")).toBe("garcia maria");
    expect(nameKey("Michael", "Herr")).toBe("herr michal");
    expect(nameKey("", "")).toBeNull();
  });
});

describe("an address and a number", () => {
  it("an address is the mailbox behind it", () => {
    expect(mailbox(" Ana.Sousa@Example.COM ")).toBe("ana.sousa@example.com");
    expect(mailbox("ana+booking@example.com")).toBe("ana@example.com");
    expect(mailbox("a.n.a+x@googlemail.com")).toBe("ana@gmail.com");
    expect(mailbox("+ana@example.com")).toBe("+ana@example.com");
    for (const none of ["", null, undefined, "ana", "@example.com", "ana@", "ana @example.com"])
      expect(mailbox(none)).toBeNull();
  });

  it("knows the addresses that channels lend, and leaves them as they are", () => {
    for (const lent of [
      "ana.sousa.70021@guest.booking.example",
      "ana-1f2e+x@guest.airbnb.com",
      "asousa.123@guest.booking.com",
      "k3j@m.expediapartnercentral.com",
      "9912@agoda-messaging.com",
      "x@guest.trip.com",
      "x@messages.homeaway.com",
      "x@guests.quickconnect.rentals",
    ]) {
      expect(isLentAddress(lent)).toBe(true);
      expect(mailbox(lent.toUpperCase())).toBe(lent);
    }
    for (const own of ["ana@airbnb.com", "ana@example.com", "guest.booking.com@example.com"])
      expect(isLentAddress(own)).toBe(false);
  });

  it("a number is the same with and without its country", () => {
    const portugal = ["+351 912 345 670", "00351 912345670", "912 345 670", "+351 (0) 912345670"];
    expect(new Set(portugal.map(phoneEnd))).toEqual(new Set(["12345670"]));
    expect(phoneEnd("+216 20 123 456")).toBe(phoneEnd("20 123 456"));
    expect(phoneEnd("٠٦١٢٣٤٥٦٧٠")).toBe("12345670");
    expect(phoneEnd("+1 (415) 555-2671")).toBe(phoneEnd("415 555 2671"));
  });

  it("a masked number and one that was typed to fill the field are none", () => {
    for (const none of ["", null, "+1 ********", "0000000000", "123456789", "0123456789", "12345"])
      expect(phoneEnd(none)).toBeNull();
    // one that only ends like that is somebody's
    expect(phoneEnd("+351 912345678")).toBe("12345678");
  });

  it("Airbnb lends the number too", () => {
    expect(isLentNumber("AirBNB")).toBe(true);
    expect(isLentNumber("Booking.com")).toBe(false);
    expect(isLentNumber(null)).toBe(false);
  });
});

describe("how much a guest looks like another", () => {
  const ana = guest("Ana", "Sousa", { email: "ana@example.com", phone: "+351 912345670" });

  it("the address or the number, and a name that fits", () => {
    expect(likeness(guest("ANA", "SOUSA", { email: "ana@example.com" }), ana)).toBe("guest");
    expect(likeness(guest("A.", "Sousa", { phone: "912345670" }), ana)).toBe("guest");
    expect(likeness(guest("", "", { phone: "912345670" }), ana)).toBe("guest");
  });

  it("only the address, only the number, only the name", () => {
    expect(likeness(guest("Rui", "Sousa", { email: "ana@example.com" }), ana)).toBe("email");
    expect(likeness(guest("Rui", "Sousa", { phone: "912345670" }), ana)).toBe("phone");
    expect(likeness(guest("Ana", "Sousa", { email: "x@guest.booking.com" }), ana)).toBe("name");
    expect(likeness(guest("Rui", "Costa"), ana)).toBeNull();
    // a given name alone is nobody
    expect(likeness(guest("Ana"), ana)).toBeNull();
  });

  it("a name from another country is another person's, and one without a country may be theirs", () => {
    const from = (country: string | null) => guest("Ana", "Sousa", { country });
    expect(likeness(from("PT"), from("BR"))).toBeNull();
    expect(likeness(from("PT"), from("PT"))).toBe("name");
    expect(likeness(from("PT"), from(null))).toBe("name");
  });

  it("a number the channel lent is nobody's the next month", () => {
    const lent = guest("Ana", "Sousa", { phone: "+351 912345670", phoneLent: true });
    expect(likeness(guest("Rui", "Costa", { phone: "912345670" }), lent)).toBeNull();
    expect(likeness({ ...lent, name: "Rui", surname: "Costa" }, ana)).toBeNull();
    expect(likeness(guest("Ana", "Sousa", { phone: "912345670" }), lent)).toBe("guest");
  });

  it("does not depend on who is asked first", () => {
    const known = fc.record({
      name: fc.constantFrom("Ana", "A", "Rui", ""),
      surname: fc.constantFrom("Sousa", "Costa", "Sousa Costa", ""),
      // mostly without a contact, or "name" and "phone" alone hardly ever come up
      email: fc.constantFrom("ana@example.com", "rui@example.com", null, null, null),
      phone: fc.constantFrom("+351 912345670", "912345670", null, null),
      country: fc.constantFrom("PT", "BR", null),
      phoneLent: fc.boolean(),
    });
    const seen = new Map<string, number>();
    fc.assert(
      fc.property(known, known, (a, b) => {
        const one = likeness(a, b);
        seen.set(String(one), (seen.get(String(one)) ?? 0) + 1);
        expect(likeness(b, a)).toBe(one);
        expect(maybeSameGuest(b, a)).toBe(maybeSameGuest(a, b));
      }),
      { numRuns: 1500 },
    );
    // every answer came up, the rarest about 35 times
    for (const like of ["guest", "email", "phone", "name", "null"])
      expect(seen.get(like) ?? 0).toBeGreaterThan(5);
  });
});

describe("who somebody should look at", () => {
  const box = { email: "travel@agency.example" };

  it("the same name on two channels, a couple, a misspelt name, other letters", () => {
    expect(maybeSameGuest(guest("Ana", "Sousa"), guest("ANA", "Sousa"))).toBe("name");
    expect(maybeSameGuest(guest("Jane", "Smith", box), guest("John", "Smith", box))).toBe("email");
    expect(maybeSameGuest(guest("Jon", "Smith", box), guest("John", "Smith", box))).toBe("email");
    expect(maybeSameGuest(guest("Иван", "Петров", box), guest("Ivan", "Petrov", box))).toBe(
      "email",
    );
  });

  it("not everybody an agency books for", () => {
    expect(maybeSameGuest(guest("Ana", "Sousa", box), guest("Rui", "Costa", box))).toBeNull();
  });
});

describe("who books", () => {
  const at = (day: number) => `2026-05-${String(day).padStart(2, "0")}T10:00:00Z`;
  const known = [
    { ...guest("Ana", "Sousa", { phone: "912345670" }), id: "number", createdAt: at(3) },
    { ...guest("Ana", "Sousa", { email: "ana@example.com" }), id: "address", createdAt: at(1) },
    { ...guest("Ana", "Sousa", { email: "ana@example.com" }), id: "later", createdAt: at(2) },
    { ...guest("Rui", "Sousa", { email: "ana@example.com" }), id: "husband", createdAt: at(4) },
    { ...guest("Ana", "Sousa"), id: "namesake", createdAt: at(5) },
  ];

  it("the address counts more than the number, and the latest is the most likely", () => {
    const who = (over: Partial<KnownGuest>) =>
      recognise(guest("Ana", "Sousa", over), known)?.id ?? null;
    expect(who({ email: "ana@example.com", phone: "912345670" })).toBe("later");
    expect(who({ phone: "+351 912 345 670" })).toBe("number");
    expect(who({ email: "ANA+trip@example.com" })).toBe("later");
  });

  it("nobody without an address or a number, however many are called the same", () => {
    expect(recognise(guest("Ana", "Sousa"), known)).toBeNull();
    expect(recognise(guest("Ana", "Sousa", { phone: "0000000" }), known)).toBeNull();
  });

  it("a name that says otherwise is somebody new", () => {
    expect(recognise(guest("Eva", "Costa", { email: "ana@example.com" }), known)).toBeNull();
    expect(recognise(guest("Rui", "", { email: "ana@example.com" }), known)?.id).toBe("husband");
  });
});
