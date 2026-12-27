import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyPerson, type StayPerson } from "@pms/core";
import { dateParts, joinDate, personFromForm, townValue } from "./check-in-form";

const ID = "11111111-1111-4111-8111-111111111111";
const form = (values: Record<string, string>): FormData => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.append(k, v);
  return fd;
};

describe("the form about one guest", () => {
  it("reads what was typed and keeps what the form did not ask", () => {
    const before: StayPerson = {
      ...emptyPerson(ID),
      firstName: "Marta",
      phone: "+351 912 345 678",
    };
    const p = personFromForm(
      ID,
      form({
        firstName: "  Marta Isabel ",
        surname: "Reis",
        nationality: "PT",
        birthDay: "7",
        birthMonth: "3",
        birthYear: "1984",
      }),
      before,
    );
    expect(p).toMatchObject({
      id: ID,
      firstName: "Marta Isabel",
      surname: "Reis",
      nationality: "PT",
      birthDate: "1984-03-07",
      phone: "+351 912 345 678",
    });
  });

  it("empties a field that was emptied", () => {
    const before: StayPerson = { ...emptyPerson(ID), surname: "Reis", birthDate: "1984-03-07" };
    const p = personFromForm(
      ID,
      form({ surname: "", birthDay: "", birthMonth: "", birthYear: "" }),
      before,
    );
    expect(p.surname).toBeNull();
    expect(p.birthDate).toBeNull();
  });

  it("a box without its tick is a no only where the form had the box", () => {
    const before: StayPerson = { ...emptyPerson(ID), sameHome: true };
    expect(personFromForm(ID, form({ askedSameHome: "1" }), before).sameHome).toBe(false);
    expect(personFromForm(ID, form({ firstName: "A" }), before).sameHome).toBe(true);
    expect(
      personFromForm(ID, form({ askedSameHome: "1", sameHome: "on" }), emptyPerson(ID)).sameHome,
    ).toBe(true);
  });

  it("a town keeps its code only while its name is the one that was recognised", () => {
    const roma = { code: "412058091", province: "RM", name: "Roma" };
    const known = {
      birthPlaceWas: "Roma",
      birthPlaceCode: roma.code,
      birthPlaceProvince: roma.province,
    };
    const read = (v: Record<string, string>) =>
      personFromForm(ID, form({ birthPlace: "", ...v })).birthPlace;
    expect(read({ birthPlace: "Roma", ...known })).toEqual(roma);
    expect(read({ birthPlace: "Milano", ...known })).toEqual({
      code: null,
      province: null,
      name: "Milano",
    });
    // one of several of the same name, picked from the list
    expect(read({ birthPlace: "Samone", birthPlacePick: townValue(roma), ...known })).toEqual(roma);
    expect(read({})).toBeNull();
  });

  it("takes a date apart and puts it together again", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date("1900-01-01T00:00:00Z"),
          max: new Date("2026-12-31T00:00:00Z"),
          noInvalidDate: true,
        }),
        (d) => {
          const iso = d.toISOString().slice(0, 10);
          expect(joinDate(dateParts(iso))).toBe(iso);
        },
      ),
    );
    expect(joinDate({ day: "", month: "", year: "" })).toBeNull();
    // half a date stays half a date: the check says what is wrong with it
    expect(joinDate({ day: "3", month: "", year: "" })).not.toBeNull();
  });
});
