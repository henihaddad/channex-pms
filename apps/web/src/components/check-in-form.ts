import { emptyPerson, parsePerson, type StayPerson, type Town } from "@pms/core";

/**
 * The form about one guest (spec 10 §10.6a), read the same way in the browser, which uses it to
 * know what to ask next, and on the server, which saves it. A field that is not on the form keeps
 * what was known before.
 */
export type FormValues = Pick<FormData, "get" | "has">;

const TEXTS = [
  "nationality",
  "firstName",
  "surname",
  "secondSurname",
  "sex",
  "birthCountry",
  "documentType",
  "documentNumber",
  "documentSupport",
  "documentCountry",
  "guardianId",
  "kinship",
  "residenceCountry",
  "address",
  "postalCode",
  "phone",
  "email",
] as const;
const TOWNS = ["birthPlace", "documentPlace", "residenceCity"] as const;
export type TownInput = (typeof TOWNS)[number];

const str = (fd: FormValues, name: string): string => {
  const v = fd.get(name);
  return typeof v === "string" ? v.trim() : "";
};

/** Day, month and year as they were typed, also when they make no date yet. */
export interface DateParts {
  day: string;
  month: string;
  year: string;
}
export function dateParts(date: string | null): DateParts {
  const [year = "", month = "", day = ""] = (date ?? "").split("-");
  return { day: day.replace(/^0(?=\d$)/, ""), month, year };
}
export function joinDate({ day, month, year }: DateParts): string | null {
  if (day === "" && month === "" && year === "") return null;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/**
 * A town: one picked from a list we offered, the one already recognised while its name is
 * still the same, or just what was typed.
 */
function town(fd: FormValues, field: TownInput): Town | null {
  const name = str(fd, field);
  const [code = "", province = "", ...rest] = str(fd, `${field}Pick`).split("|");
  if (code !== "" && rest.length > 0)
    return { code, province: province || null, name: rest.join("|") };
  if (name === "") return null;
  const same = name === str(fd, `${field}Was`);
  return {
    name,
    code: same ? str(fd, `${field}Code`) || null : null,
    province: same ? str(fd, `${field}Province`) || null : null,
  };
}

/** What a choice of `townChoices` is sent as. */
export const townValue = (t: Town): string => `${t.code ?? ""}|${t.province ?? ""}|${t.name}`;

export function personFromForm(id: string, fd: FormValues, before?: StayPerson): StayPerson {
  const raw: Record<string, unknown> = { ...(before ?? emptyPerson(id)) };
  for (const field of TEXTS) if (fd.has(field)) raw[field] = str(fd, field);
  for (const field of TOWNS) if (fd.has(field)) raw[field] = town(fd, field);
  if (fd.has("birthYear"))
    raw.birthDate = joinDate({
      day: str(fd, "birthDay"),
      month: str(fd, "birthMonth"),
      year: str(fd, "birthYear"),
    });
  // a box without its tick sends nothing, so the form says that it had one
  if (fd.has("askedSameHome")) raw.sameHome = fd.has("sameHome");
  return parsePerson(id, raw);
}
