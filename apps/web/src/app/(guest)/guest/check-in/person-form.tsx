"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  checkPeople,
  documentTypesOf,
  KINSHIPS,
  sexesOf,
  type PersonField,
  type PersonState,
  type RegistrationStay,
  type StayPerson,
  type Town,
} from "@pms/core";
import { dateParts, personFromForm, townValue, type TownInput } from "@/components/check-in-form";
import {
  documentLabel,
  fieldLabel,
  personName,
  problemText,
  type SayCheckIn,
} from "@/components/check-in-text";
import { SubmitButton } from "@/components/ui";
import { savePersonAction } from "./check-in.actions";
import { BirthDate, Choice, fieldId, Pick, TextLine } from "./fields";

export interface CountryName {
  code: string;
  name: string;
}

/** The form's parts, in the order they are asked; one without a question is left out. */
const GROUPS = [
  [
    "who",
    ["nationality", "firstName", "surname", "birthDate", "sex", "birthCountry", "birthPlace"],
  ],
  [
    "document",
    [
      "documentType",
      "documentNumber",
      "documentSupport",
      "secondSurname",
      "documentCountry",
      "documentPlace",
    ],
  ],
  ["child", ["guardianId", "kinship"]],
  ["home", ["residenceCountry", "address", "postalCode", "residenceCity"]],
  ["reach", ["phone", "email"]],
] as const satisfies ReadonlyArray<readonly [string, readonly PersonField[]]>;

/** Most people live in, and have a document of, the country they are from: shown, and theirs to change. */
const likely = (p: StayPerson): StayPerson => ({
  ...p,
  documentCountry: p.documentCountry ?? p.nationality,
  residenceCountry: p.residenceCountry ?? p.nationality,
});

/**
 * Everything about one guest (spec 10 §10.6a; persona: the guest before the stay). What is asked
 * follows from the answers, worked out by the same rules here and on the server: without a
 * script the page asks the rest after the first save, and nothing that was typed is lost.
 */
export function PersonForm({
  person: saved,
  n,
  people,
  stay,
  check,
  towns,
  countries,
  often,
  months,
  last,
}: {
  person: StayPerson;
  /** "Guest 2", for as long as they have no name. */
  n: number;
  /** Everyone of the stay who has been saved, in order; this guest may be one of them. */
  people: readonly StayPerson[];
  stay: RegistrationStay;
  /** Say at once what is missing: the guest has tried to go on. */
  check: boolean;
  /** Towns the server could not be sure about, with the ones the guest may have meant. */
  towns: Readonly<Partial<Record<TownInput, readonly Town[]>>>;
  countries: readonly CountryName[];
  /** The countries this guest most likely needs, for the top of the list. */
  often: readonly string[];
  months: readonly string[];
  last: boolean;
}) {
  const t = useTranslations("checkIn");
  const say = t as unknown as SayCheckIn;
  const form = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const [person, setPerson] = useState(saved);
  const [tried, setTried] = useState(check);

  const stateOf = (p: StayPerson): PersonState => {
    const now = likely(p);
    const known = people.some((x) => x.id === p.id);
    const all = known ? people.map((x) => (x.id === p.id ? now : x)) : [...people, now];
    return checkPeople(all, stay).find((s) => s.person === now)!;
  };
  const state = stateOf(person);
  const now = state.person;
  const asked = new Set(state.asked);

  // only the server knows the towns: here an unknown one is no mistake yet
  const doubtful = (field: TownInput, p: StayPerson): boolean =>
    towns[field] !== undefined && p[field]?.name === saved[field]?.name;
  const problemsOf = (s: PersonState) =>
    s.problems.filter((p) => p.problem !== "town" || doubtful(p.field as TownInput, s.person));
  const problems = problemsOf(state);
  const error = (field: PersonField): string | null => {
    const p = tried ? problems.find((x) => x.field === field) : undefined;
    return p ? problemText(p, say) : null;
  };

  /** What stands in the form now, also what was typed before this script was there. */
  const read = useCallback((el: HTMLFormElement) => {
    setPerson((before) => {
      const next = personFromForm(before.id, new FormData(el), before);
      return JSON.stringify(next) === JSON.stringify(before) ? before : next;
    });
  }, []);
  const mount = useCallback(
    (el: HTMLFormElement | null) => {
      form.current = el;
      if (el) read(el);
    },
    [read],
  );
  useEffect(() => {
    if (check) summary.current?.focus();
  }, [check]);

  const common = countries.filter((c) => often.includes(c.code));
  const country = (
    field: "nationality" | "birthCountry" | "documentCountry" | "residenceCountry",
  ) => (
    <Pick
      name={field}
      label={label(field)}
      error={error(field)}
      empty={t("choose")}
      defaultValue={now[field]}
      autoComplete={field === "residenceCountry" && state.head ? "country" : "off"}
    >
      {common.map((c) => (
        <option key={`often-${c.code}`} value={c.code}>
          {c.name}
        </option>
      ))}
      {common.length > 0 ? <hr /> : null}
      {countries.map((c) => (
        <option key={c.code} value={c.code}>
          {c.name}
        </option>
      ))}
    </Pick>
  );
  const text = (
    field: Exclude<PersonField, "birthDate" | "birthPlace" | "documentPlace" | "residenceCity">,
    hint?: string,
    input: React.ComponentProps<"input"> = {},
  ) => (
    <TextLine
      name={field}
      label={label(field)}
      hint={hint}
      error={error(field)}
      defaultValue={now[field] ?? ""}
      {...input}
      autoComplete={state.head ? input.autoComplete : "off"}
    />
  );
  const town = (field: TownInput, hint?: string, autoComplete?: string) => {
    const value = person[field];
    const known = saved[field];
    const offer = doubtful(field, person) ? (towns[field] ?? []) : [];
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <TextLine
          name={field}
          label={label(field)}
          hint={hint}
          error={offer.length > 0 && tried ? t("problems.townChoose") : error(field)}
          defaultValue={value?.name ?? ""}
          autoComplete={state.head && autoComplete ? autoComplete : "off"}
        />
        {known?.code ? (
          <>
            <input type="hidden" name={`${field}Was`} value={known.name} />
            <input type="hidden" name={`${field}Code`} value={known.code} />
            <input type="hidden" name={`${field}Province`} value={known.province ?? ""} />
          </>
        ) : null}
        {offer.length > 0 ? (
          <Choice
            name={`${field}Pick`}
            label={t("townWhich", { town: value?.name ?? "" })}
            value={null}
            options={offer.map((x) => ({
              value: townValue(x),
              label: x.province ? `${x.name} (${x.province})` : x.name,
            }))}
          />
        ) : null}
      </div>
    );
  };
  function label(field: PersonField): string {
    return fieldLabel(field, now, say);
  }

  const adults = people.filter((p) => p.id !== person.id && !isYoung(p));
  function isYoung(p: StayPerson): boolean {
    return checkPeople(people, stay).find((s) => s.person.id === p.id)?.child === true;
  }
  const guardian = adults.find((a) => a.id === now.guardianId) ?? adults[0] ?? null;
  const { authority } = stay;

  const question = (field: PersonField): React.ReactNode => {
    switch (field) {
      case "nationality":
      case "birthCountry":
      case "documentCountry":
      case "residenceCountry":
        return country(field);
      case "firstName":
        return text(
          field,
          authority === "siba" || authority === "police_form" ? t("hints.firstName") : undefined,
          { autoComplete: "given-name" },
        );
      case "surname":
        return text(field, undefined, { autoComplete: "family-name" });
      case "secondSurname":
        return text(field);
      case "birthDate":
        return (
          <BirthDate
            label={label(field)}
            error={error(field)}
            parts={dateParts(now.birthDate)}
            months={months}
            words={{ day: t("day"), month: t("month"), year: t("year") }}
            autoComplete={state.head}
          />
        );
      case "sex":
        return (
          <Choice
            name={field}
            label={label(field)}
            hint={t("hints.sex")}
            error={error(field)}
            value={now.sex}
            options={sexesOf(authority).map((x) => ({ value: x, label: t(`sex.${x}`) }))}
          />
        );
      case "documentType":
        return (
          <Choice
            name={field}
            label={label(field)}
            error={error(field)}
            value={now.documentType}
            options={documentTypesOf(authority).map((x) => ({
              value: x,
              label: documentLabel(x, now.nationality, say),
            }))}
          />
        );
      case "documentNumber":
        return text(field, undefined, { autoCapitalize: "characters", spellCheck: false });
      case "documentSupport":
        return text(
          field,
          now.documentType === "residence_card" ? t("hints.supportNie") : t("hints.supportDni"),
          { autoCapitalize: "characters", spellCheck: false },
        );
      case "birthPlace":
        return town(field, authority === "alloggiati" ? t("hints.townItalian") : undefined);
      case "documentPlace":
        return town(field, t("hints.documentPlace"));
      case "residenceCity":
        return town(field, undefined, "address-level2");
      case "guardianId":
        return (
          <Pick
            name={field}
            label={label(field)}
            error={error(field)}
            empty={t("choose")}
            defaultValue={guardian?.id ?? null}
          >
            {adults.map((a) => (
              <option key={a.id} value={a.id}>
                {personName(a, people.indexOf(a) + 1, say)}
              </option>
            ))}
          </Pick>
        );
      case "kinship":
        return (
          <Choice
            name={field}
            label={
              guardian?.firstName
                ? t("fields.kinshipOf", { adult: guardian.firstName })
                : t("fields.kinship")
            }
            error={error(field)}
            value={now.kinship}
            options={KINSHIPS.map((x) => ({ value: x, label: t(`kinship.${x}`) }))}
          />
        );
      case "address":
        return text(field, undefined, { autoComplete: "street-address" });
      case "postalCode":
        return text(field, undefined, { autoComplete: "postal-code" });
      case "phone":
        return text(field, t("hints.phone"), { type: "tel", autoComplete: "tel" });
      case "email":
        return text(field, undefined, {
          type: "email",
          autoComplete: "email",
          spellCheck: false,
        });
    }
  };

  // Spain and France want an address of everyone; most people share one with the first guest
  const shares =
    !state.head &&
    (authority === "ses" || (authority === "police_form" && asked.has("birthCountry")));
  const first = people.find((p) => p.id !== person.id && !isYoung(p));
  const shown = tried ? problems : [];

  return (
    <form
      ref={mount}
      action={savePersonAction}
      onChange={(e) => read(e.currentTarget)}
      onSubmit={(e) => {
        const by = (e.nativeEvent as SubmitEvent).submitter;
        if (by?.getAttribute("name") === "later") return;
        const typed = personFromForm(person.id, new FormData(e.currentTarget), person);
        if (problemsOf(stateOf(typed)).filter((p) => p.problem !== "town").length === 0) return;
        e.preventDefault();
        setPerson(typed);
        setTried(true);
        // the list of what is missing is there once this has been drawn
        requestAnimationFrame(() => summary.current?.focus());
      }}
      noValidate
      className="flex flex-col gap-6"
      data-testid="person-form"
      data-guest={n}
    >
      <input type="hidden" name="id" value={person.id} />
      {shown.length > 0 ? (
        <div
          ref={summary}
          tabIndex={-1}
          role="alert"
          className="rounded-control border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger-soft-foreground"
          data-testid="person-problems"
        >
          <p className="font-semibold">{t("missingTitle", { n: shown.length })}</p>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {shown.map((p) => (
              <li key={p.field}>
                <a
                  href={`#${fieldId(p.field)}`}
                  className="inline-block py-0.5 underline underline-offset-2"
                  onClick={(e) => {
                    e.preventDefault();
                    const el = document.getElementById(fieldId(p.field));
                    el?.scrollIntoView({ block: "center" });
                    (el?.querySelector<HTMLElement>("input, select") ?? el)?.focus();
                  }}
                >
                  {label(p.field)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {GROUPS.map(([group, fields]) => {
        const here = fields.filter((f) => asked.has(f));
        const sameHome = group === "home" && shares && first;
        if (here.length === 0 && !sameHome) return null;
        return (
          <fieldset key={group} className="flex min-w-0 flex-col gap-4">
            <legend className="mb-3 font-display text-base font-bold text-foreground">
              {group === "who" && !state.head ? t("groups.them") : t(`groups.${group}`)}
            </legend>
            {sameHome ? (
              <label className="flex items-start gap-2.5 text-sm">
                <input type="hidden" name="askedSameHome" value="1" />
                <input
                  type="checkbox"
                  name="sameHome"
                  defaultChecked={now.sameHome}
                  className="mt-0.5 size-4.5 shrink-0 rounded-md border-border accent-accent"
                />
                <span>{t("sameHome", { name: personName(first, 1, say) })}</span>
              </label>
            ) : null}
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
              {here.map((f) => (
                <div key={f} className={WIDE.has(f) ? "sm:col-span-2" : undefined}>
                  {question(f)}
                </div>
              ))}
            </div>
          </fieldset>
        );
      })}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <SubmitButton size="lg" testId="save-person" pendingLabel={t("saving")}>
          {last ? t("saveLast") : t("saveNext")}
        </SubmitButton>
        <SubmitButton
          variant="ghost"
          size="lg"
          name="later"
          value="1"
          testId="save-later"
          pendingLabel={t("saving")}
        >
          {t("later")}
        </SubmitButton>
      </div>
    </form>
  );
}

const WIDE: ReadonlySet<PersonField> = new Set([
  "nationality",
  "birthDate",
  "sex",
  "documentType",
  "kinship",
  "address",
]);
