"use client";

import { useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import {
  establishmentFields,
  establishmentProblems,
  type Authority,
  type Establishment,
  type EstablishmentField,
} from "@pms/core";
import { AUTHORITY_NAMES } from "@/components/check-in-text";
import { ReadOnly, useMay } from "@/components/doors";
import { Alert, announce, Button, Card, Chip, cn, Select } from "@/components/ui";
import type { SetupListing } from "@/server/check-in-setup";
import { saveNumbersAction } from "../check-in.actions";

/** Fields that belong together on one line, and how wide each of them is. */
const HALF: ReadonlySet<EstablishmentField> = new Set([
  "nif",
  "unit",
  "locality",
  "postalCode",
  "phone",
  "contact",
  "email",
  "lastFile",
  "code",
]);
/** The same for every listing of a host: whoever has typed them once can take them over. */
const SHARED: readonly EstablishmentField[] = ["nif", "phone", "contact", "email"];

/**
 * What the authorities call each listing (spec 10 §10.6a). Entered once; whatever the listing
 * already says is filled in, and a number that cannot be right is said at once.
 */
export function Numbers({
  listings,
  open,
}: {
  listings: readonly SetupListing[];
  /** The listing the page is about: its form is open. */
  open: string | null;
}) {
  const t = useTranslations("checkInSetup.numbers");
  const has = (a: Authority) => listings.some((l) => l.authority === a);
  const rows = listings.filter((l) => l.authority && establishmentFields(l.authority).length > 0);
  if (!listings.some((l) => l.authority)) return null;
  return (
    <Card
      id="numbers"
      title={t("title")}
      description={t("sub")}
      className="flex scroll-mt-24 flex-col gap-3"
      data-testid="numbers"
    >
      {rows.length > 0 ? (
        <div className="divide-y divide-border">
          {rows.map((l) => (
            <Listing
              // what was saved, or filled in from the listing, starts the form again
              key={`${l.id}:${JSON.stringify(l.numbers)}`}
              listing={l}
              authority={l.authority!}
              others={rows.filter((o) => o.id !== l.id && o.authority === l.authority && o.saved)}
              open={l.id === open}
            />
          ))}
        </div>
      ) : null}
      {has("siba") ? (
        <p className="text-xs leading-relaxed text-muted">
          {t.rich("siba", {
            a: (chunks) => (
              <a
                href="https://siba.ssi.gov.pt/ajuda/perguntas-tecnicas/"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-accent hover:underline"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
      ) : null}
      {has("ses") ? <p className="text-xs leading-relaxed text-muted">{t("ses")}</p> : null}
      {has("alloggiati") ? (
        <p className="text-xs leading-relaxed text-muted">{t("alloggiati")}</p>
      ) : null}
      {has("police_form") ? (
        <p className="text-xs leading-relaxed text-muted">{t("police_form")}</p>
      ) : null}
    </Card>
  );
}

function Listing({
  listing: l,
  authority,
  others,
  open,
}: {
  listing: SetupListing;
  authority: Authority;
  others: readonly SetupListing[];
  open: boolean;
}) {
  const t = useTranslations("checkInSetup.numbers");
  const id = useId();
  const [numbers, setNumbers] = useState<Establishment>(l.numbers);
  // a problem is said once somebody has tried to save, not while they still type
  const [wrong, setWrong] = useState<readonly EstablishmentField[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, act] = useTransition();
  const edits = useMay()("property:update");
  const fields = establishmentFields(authority);
  const complete = l.saved && l.problems.length === 0;
  const set = (field: EstablishmentField, value: string) => {
    setNumbers((n) => ({ ...n, [field]: value }));
    setWrong((w) => w.filter((f) => f !== field));
  };
  const save = () => {
    const problems = establishmentProblems(authority, numbers);
    setWrong(problems);
    if (problems[0]) {
      document.getElementById(`${id}-${problems[0]}`)?.focus();
      return;
    }
    act(async () => {
      const r = await saveNumbersAction({ propertyId: l.id, numbers }).catch(() => null);
      setFailed(!r?.ok);
      if (r?.ok) setWrong(r.problems);
      announce(r?.ok && r.problems.length === 0 ? t("saved", { listing: l.title }) : t("failed"));
    });
  };
  return (
    <details open={open || undefined} className="py-1" data-testid="numbers-listing">
      <summary className="flex cursor-pointer items-center gap-3 py-2.5 text-sm">
        <span className="min-w-0 flex-1 truncate font-semibold">
          <bdi>{l.title}</bdi>
        </span>
        <span className="text-xs text-muted">{AUTHORITY_NAMES[authority]}</span>
        <Chip size="sm" color={complete ? "success" : "warning"}>
          {t(complete ? "entered" : "missing")}
        </Chip>
      </summary>
      <ReadOnly unless="property:update" quiet>
        {" "}
        <form
          noValidate
          className="flex flex-col gap-3 pt-1 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {edits && others.length > 0 && !l.saved ? (
            <Select
              label={t("copy")}
              size="sm"
              className="w-full sm:w-72"
              value=""
              onChange={(from) => {
                const other = others.find((o) => o.id === from)?.numbers;
                if (!other) return;
                setNumbers((n) => ({
                  ...n,
                  ...Object.fromEntries(SHARED.map((f) => [f, other[f]])),
                }));
                setWrong([]);
              }}
            >
              <option value="">{t("copyFrom")}</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </Select>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            {fields.map((f) => {
              const bad = wrong.includes(f);
              const field = `${id}-${f}`;
              const hint = HINTS.has(f);
              return (
                <div
                  key={f}
                  className={cn("flex min-w-0 flex-col gap-1", HALF.has(f) ? "" : "col-span-2")}
                >
                  <label htmlFor={field} className="text-[13px] font-semibold">
                    {t(`fields.${f}`)}
                  </label>
                  <input
                    id={field}
                    name={f}
                    value={numbers[f]}
                    onChange={(e) => set(f, e.target.value)}
                    inputMode={NUMERIC.has(f) ? "numeric" : f === "email" ? "email" : "text"}
                    autoComplete="off"
                    aria-invalid={bad || undefined}
                    aria-describedby={
                      [bad ? `${field}-err` : "", hint ? `${field}-hint` : ""]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    data-testid={`number-${f}`}
                    className="h-10 w-full rounded-control border border-border-control bg-surface px-3 text-sm aria-invalid:border-danger pointer-coarse:h-11"
                  />
                  {bad ? (
                    <span id={`${field}-err`} className="text-xs text-danger">
                      {numbers[f].trim() === "" ? t("wrong.empty") : t(`wrong.${f}`)}
                    </span>
                  ) : null}
                  {hint ? (
                    <span id={`${field}-hint`} className="text-xs text-muted">
                      {t(`hints.${f as "unit"}`)}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
          {failed ? <Alert>{t("failed")}</Alert> : null}
          <Button
            type="submit"
            size="sm"
            className="self-start"
            disabled={busy}
            aria-busy={busy || undefined}
            aria-label={t("saveNamed", { listing: l.title })}
            data-testid="save-numbers"
          >
            {t("save")}
          </Button>
        </form>
      </ReadOnly>
    </details>
  );
}
const HINTS: ReadonlySet<EstablishmentField> = new Set(["nif", "unit", "name", "lastFile", "code"]);
const NUMERIC: ReadonlySet<EstablishmentField> = new Set(["nif", "unit", "lastFile"]);
