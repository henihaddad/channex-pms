import { getTranslations } from "next-intl/server";
import {
  ageOn,
  checkPeople,
  emptyPerson,
  headOf,
  homeOf,
  LocalDate,
  OWN_FORM,
  PERSON_FIELDS,
  realDate,
  type Authority,
  type PersonField,
  type PersonState,
  type RegistrationStay,
  type StayPerson,
} from "@pms/core";
import { rawRows, sql, type AgreementCopy } from "@pms/db";
import { checkInRepo, checkInsArriving, referenceOf, type StayCheckIn } from "@pms/jobs";
import {
  AUTHORITY_NAMES,
  documentLabel,
  fieldLabel,
  type SayCheckIn,
} from "../components/check-in-text";
import { SHEET_WORDS, type SheetWords } from "../components/sheet-words";
import { checkInDeps, stayOf } from "./check-in-desk";
import type { ActorCtx } from "./with-permission";

/**
 * What guests answered, in the open: the printed sheets of one stay and the table of everybody
 * (spec 10 §10.6a). Whoever loads these needs `booking:read_pii`, and it is written down.
 */
export interface SheetLine {
  label: string;
  /** The same in English, for the guest who signs it; null when the label is all there is. */
  english: string | null;
  /** Empty: nobody has answered it, and there is room to write. */
  value: string | null;
}

export interface SheetPerson {
  id: string;
  title: SheetLine;
  lines: SheetLine[];
  /** Children on this adult's form. */
  children: SheetLine | null;
  signs: boolean;
}

export interface StaySheets {
  authority: Authority | null;
  authorityName: string | null;
  /** The language of the sheet; the English goes next to it. */
  lang: string;
  title: SheetLine;
  stay: SheetLine[];
  people: SheetPerson[];
  signature: SheetLine;
  /** Each form is a paper of its own, as in France. */
  ownPages: boolean;
  forgotten: boolean;
  agreement: (AgreementCopy & { property: string; reference: string; timezone: string }) | null;
}

/** From fourteen on a traveller signs in Spain (Real Decreto 933/2021, art. 4.2). */
const SIGNS_FROM = 14;
/** Somebody from abroad, for the questions of a sheet nobody has filled in. */
const ABROAD = "DE";

const signs = (authority: Authority | null, p: StayPerson, arrival: string): boolean => {
  const born = realDate(p.birthDate);
  if (authority === "police_form") return true;
  return authority === "ses" && (born === null || ageOn(born, arrival) >= SIGNS_FROM);
};

export async function staySheets(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string },
): Promise<StaySheets> {
  const c = await stayOf(ctx, i);
  const deps = await checkInDeps();
  const { row, view } = c;
  const { authority, stay } = view;
  const words = authority === null ? null : SHEET_WORDS[authority];
  const locale = words?.locale ?? ctx.locale;
  const [own, en] = (await Promise.all(
    [ctx.locale, "en"].map((l) => getTranslations({ locale: l, namespace: "checkIn" })),
  )) as unknown as [SayCheckIn, SayCheckIn];
  const [sheet, sheetEn] = (await Promise.all(
    [ctx.locale, "en"].map((l) => getTranslations({ locale: l, namespace: "checkInSheets" })),
  )) as unknown as [SayCheckIn, SayCheckIn];
  const line = (
    key:
      | "title"
      | "property"
      | "address"
      | "reference"
      | "arrival"
      | "departure"
      | "guest"
      | "children"
      | "signature",
    value: string | null,
  ): SheetLine => ({
    label: words?.[key] ?? sheet(key),
    english: words ? sheetEn(key) : null,
    value,
  });
  const day = dayFormat(locale);
  const [place] = await rawRows<{ address: Record<string, unknown> | null }>(
    ctx.tx,
    sql`select address from property where id = ${row.propertyId}`,
  );
  const { street, postcode, city } = place?.address ?? {};
  const address = [street, postcode, city]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean)
    .join(", ");
  const people = view.forgotten ? [] : everybody(c);
  const head = headOf(
    people.map((p) => p.person),
    stay,
  );
  const onOwnForm = (p: StayPerson): boolean => {
    const born = realDate(p.birthDate);
    return p.id === head?.id || born === null || ageOn(born, stay.arrivalDate) >= OWN_FORM;
  };
  const forms = authority === "police_form" ? people.filter((p) => onOwnForm(p.person)) : people;
  const say = (state: PersonState): SheetLine[] =>
    fieldsOf(state, stay).map((field) => ({
      label: words?.fields[field] ?? fieldLabel(field, state.person, own),
      english: words ? fieldLabel(field, state.person, en) : null,
      value: valueOf(field, state.person, head ?? state.person, people, words, own, locale),
    }));
  const named = (p: StayPerson): string => [p.firstName, p.surname].filter(Boolean).join(" ");
  const agreement = await checkInRepo(deps, ctx.tx, ctx.orgId).agreement(i.bookingId);
  return {
    authority,
    authorityName: authority && AUTHORITY_NAMES[authority],
    lang: locale.slice(0, 2),
    title: line("title", null),
    stay: [
      line("property", row.propertyTitle),
      line("address", address || null),
      line("arrival", day(stay.arrivalDate)),
      line("departure", day(stay.departureDate)),
      line("reference", referenceOf(row)),
    ],
    people: forms.map((state, n) => {
      const kids =
        authority === "police_form" && state.person.id === (head?.id ?? "")
          ? people.filter((p) => !forms.includes(p)).map((p) => named(p.person))
          : [];
      return {
        id: state.person.id,
        title: line("guest", String(n + 1)),
        lines: say(state),
        children: kids.length > 0 ? line("children", kids.join(", ")) : null,
        signs: signs(authority, state.person, stay.arrivalDate),
      };
    }),
    signature: line("signature", null),
    ownPages: authority === "police_form",
    forgotten: view.forgotten,
    agreement: agreement && {
      ...agreement,
      property: row.propertyTitle,
      reference: referenceOf(row),
      timezone: row.stay.timezone,
    },
  };
}

/** Whoever the authority hears of, and an empty form for everybody nobody has named yet. */
function everybody(c: StayCheckIn): PersonState[] {
  const { stay, coming, people } = c.view;
  const known = people.filter((p) => p.reported !== false || stay.authority === null);
  const blank = Array.from({ length: Math.max(0, coming - people.length) }, (_, i) =>
    emptyPerson(`blank-${i}`),
  );
  return [...known, ...checkPeople(blank, stay)];
}

/** What this person is asked; of somebody we know nothing about, what somebody from abroad is. */
function fieldsOf(state: PersonState, stay: RegistrationStay): PersonField[] {
  const p = state.person;
  const asked =
    p.nationality !== null || stay.authority === null
      ? state.asked
      : (checkPeople(
          [{ ...p, nationality: ABROAD, sameHome: state.head ? p.sameHome : true }],
          stay,
        )[0]?.asked ?? []);
  const home: readonly PersonField[] =
    stay.authority === "ses" || stay.authority === "police_form"
      ? ["residenceCountry", "address", "postalCode", "residenceCity"]
      : [];
  const all = new Set<PersonField>([...asked, ...home]);
  return PERSON_FIELDS.filter((f) => all.has(f));
}

function valueOf(
  field: PersonField,
  p: StayPerson,
  head: StayPerson,
  people: readonly PersonState[],
  words: SheetWords | null,
  t: SayCheckIn,
  locale: string,
): string | null {
  const home = homeOf(p, head);
  switch (field) {
    case "birthDate":
      return p.birthDate && realDate(p.birthDate) ? dayFormat(locale)(p.birthDate) : p.birthDate;
    case "nationality":
    case "birthCountry":
    case "documentCountry":
      return countryName(p[field], locale);
    case "residenceCountry":
      return countryName(home.residenceCountry, locale);
    case "address":
    case "postalCode":
      return home[field];
    case "residenceCity":
      return townName(home.residenceCity);
    case "birthPlace":
    case "documentPlace":
      return townName(p[field]);
    case "sex":
      return p.sex && (words?.sex[p.sex] ?? t(`sex.${p.sex}`));
    case "documentType":
      return (
        p.documentType &&
        (words?.documents[p.documentType] ?? documentLabel(p.documentType, p.nationality, t))
      );
    case "kinship":
      return p.kinship && (words?.kinship[p.kinship] ?? t(`kinship.${p.kinship}`));
    case "guardianId": {
      const adult = people.find((x) => x.person.id === p.guardianId)?.person ?? head;
      return [adult.firstName, adult.surname].filter(Boolean).join(" ") || null;
    }
    default:
      return p[field];
  }
}

const dayFormat = (locale: string) => {
  const f = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
  return (iso: string): string => f.format(new Date(`${iso}T00:00:00Z`));
};
const countryName = (code: string | null, locale: string): string | null =>
  code && (new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code);
const townName = (t: StayPerson["birthPlace"]): string | null =>
  t && (t.province ? `${t.name} (${t.province})` : t.name);

// ---- the table -------------------------------------------------------------------------------

const COLUMNS = [
  "property",
  "country",
  "arrival",
  "departure",
  "reference",
  "guest",
  "of",
  ...PERSON_FIELDS.map((f) => f.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`)),
  "reported",
  "complete",
] as const;

/** A text a spreadsheet does not take for a formula, whatever a guest has written. */
const cell = (v: string | number | null): string => {
  const s = v === null ? "" : String(v);
  return `"${(/^[=@\t\r]|^[+-](?![\d\s()./-]*$)/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** Every guest of the stays between two days with what they answered, one line each. */
export async function answersTable(
  ctx: ActorCtx,
  from: string | null,
  to: string | null,
): Promise<{ name: string; body: string; stays: number }> {
  const deps = await checkInDeps();
  const today = deps.clock.today("UTC");
  const first = from ?? today.toString();
  const last = to ?? LocalDate.parse(first).plusDays(7).toString();
  const stays = await checkInsArriving(deps, ctx.tx, ctx.orgId, first, last);
  const lines = stays.flatMap(({ row, view }) => {
    const head = headOf(
      view.people.map((p) => p.person),
      view.stay,
    );
    return view.people.map((p, n) => {
      const home = head ? homeOf(p.person, head) : null;
      const value = (f: PersonField): string | null => {
        const v = home && f in home ? home[f as keyof typeof home] : p.person[f];
        return v === null ? null : typeof v === "string" ? v : v.name;
      };
      return [
        row.propertyTitle,
        row.stay.country,
        view.stay.arrivalDate,
        view.stay.departureDate,
        referenceOf(row),
        n + 1,
        view.coming,
        ...PERSON_FIELDS.map((f) => (p.asked.includes(f) || (home && f in home) ? value(f) : null)),
        p.reported === null ? "" : p.reported ? "yes" : "no",
        p.problems.length === 0 ? "yes" : "no",
      ]
        .map(cell)
        .join(",");
    });
  });
  return {
    name: `guests-${first}-${last}.csv`,
    // the mark at the start tells a spreadsheet that the names are written in UTF-8
    body: `\uFEFF${[COLUMNS.join(","), ...lines].join("\r\n")}\r\n`,
    stays: stays.length,
  };
}
