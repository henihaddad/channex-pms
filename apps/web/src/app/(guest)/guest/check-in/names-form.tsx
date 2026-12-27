"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { announce, Button, Input, SubmitButton } from "@/components/ui";
import { saveNamesAction } from "./check-in.actions";

export interface NameRow {
  id: string;
  firstName: string;
  surname: string;
}

/** Everyone's name on one page, where the listing asks for nothing else. */
export function NamesForm({
  rows: saved,
  most,
  check,
}: {
  rows: readonly NameRow[];
  most: number;
  check: boolean;
}) {
  const t = useTranslations("checkIn");
  const [rows, setRows] = useState(saved);
  const [tried, setTried] = useState(check);
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const value = (row: NameRow, field: "firstName" | "surname"): string =>
    typed[`${row.id}-${field}`] ?? row[field];
  // a single name goes where the last name is, as in a passport
  const nameless = (row: NameRow): boolean => !value(row, "surname");
  const input = (row: NameRow, field: "firstName" | "surname", i: number) => {
    const wrong = tried && field === "surname" && nameless(row);
    return (
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted">{t(`fields.${field}`)}</span>
        <Input
          name={field}
          dir="auto"
          defaultValue={row[field]}
          autoComplete={i === 0 ? (field === "firstName" ? "given-name" : "family-name") : "off"}
          onChange={(e) =>
            setTyped((v) => ({ ...v, [`${row.id}-${field}`]: e.target.value.trim() }))
          }
          aria-invalid={wrong ? true : undefined}
          aria-describedby={wrong ? `${row.id}-err` : undefined}
          className="h-11 text-base sm:text-sm"
        />
      </label>
    );
  };
  return (
    <form
      action={saveNamesAction}
      onSubmit={(e) => {
        const by = (e.nativeEvent as SubmitEvent).submitter;
        if (by?.getAttribute("name") === "later" || !rows.some(nameless)) return;
        e.preventDefault();
        setTried(true);
        const at = rows.findIndex(nameless);
        e.currentTarget.querySelectorAll<HTMLInputElement>("input[name=surname]")[at]?.focus();
      }}
      noValidate
      className="flex flex-col gap-5"
      data-testid="names-form"
    >
      <input type="hidden" name="step" value="guests" />
      <ul className="flex flex-col gap-3">
        {rows.map((row, i) => (
          <li key={row.id}>
            <div role="group" aria-labelledby={`${row.id}-n`} className="flex flex-col gap-1">
              <div className="flex min-h-9 items-center justify-between gap-3">
                <span id={`${row.id}-n`} className="text-sm font-semibold">
                  {t("guestN", { n: i + 1 })}
                </span>
                {rows.length > 1 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="-me-3"
                    aria-label={t("removeN", { n: i + 1 })}
                    onClick={() => {
                      setRows((r) => r.filter((x) => x.id !== row.id));
                      announce(t("removed"));
                    }}
                  >
                    {t("remove")}
                  </Button>
                ) : null}
              </div>
              <input type="hidden" name="id" value={row.id} />
              <div className="grid grid-cols-2 gap-2">
                {input(row, "firstName", i)}
                {input(row, "surname", i)}
              </div>
              {tried && nameless(row) ? (
                <p id={`${row.id}-err`} className="mt-1 text-xs font-medium text-danger">
                  {t("problems.name")}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {rows.length < most ? (
        <Button
          variant="secondary"
          className="self-start"
          data-testid="add-guest"
          onClick={() =>
            setRows((r) => [...r, { id: crypto.randomUUID(), firstName: "", surname: "" }])
          }
        >
          {t("add")}
        </Button>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <SubmitButton size="lg" testId="save-names" pendingLabel={t("saving")}>
          {t("saveNext")}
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
