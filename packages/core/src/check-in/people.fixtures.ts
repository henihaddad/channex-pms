import { emptyPerson } from "./people.js";
import type { RegistrationStay, StayPerson, Town } from "./types.js";

export const town = (name: string, code: string | null = null, province: string | null = null) =>
  ({ name, code, province }) satisfies Town;

export const guest = (id: string, over: Partial<StayPerson> = {}): StayPerson => ({
  ...emptyPerson(id),
  ...over,
});

export const stayIn = (
  authority: RegistrationStay["authority"],
  over: Partial<RegistrationStay> = {},
): RegistrationStay => ({
  authority,
  arrivalDate: "2026-12-29",
  departureDate: "2027-01-03",
  party: "family",
  ...over,
});

/** Someone who answered everything any of the four countries asks for. */
export const complete = (id: string, over: Partial<StayPerson> = {}): StayPerson =>
  guest(id, {
    firstName: "Hugo",
    surname: "Müller",
    sex: "male",
    birthDate: "1984-03-09",
    nationality: "DE",
    birthCountry: "DE",
    birthPlace: town("Köln"),
    documentType: "passport",
    documentNumber: "C01X 0006H",
    documentCountry: "DE",
    residenceCountry: "DE",
    address: "Ringstraße 4",
    postalCode: "50667",
    residenceCity: town("Köln"),
    phone: "+49 170 1234567",
    email: "hugo@example.com",
    ...over,
  });
