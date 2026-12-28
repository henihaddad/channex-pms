"use client";

import { useActionState, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { AgreementTerms } from "@pms/core";
import { Alert, Checkbox, DateInput, Input, Label, Select, SubmitButton } from "@/components/ui";
import {
  EXPENSE_CATEGORIES,
  exampleMonth,
  readTerms,
  termFields,
  TERM_CHOICES,
} from "@/lib/agreement-terms";
import { capital, money, percentBps, signed } from "@/lib/format";
import { submitKept } from "@/lib/submit-kept";
import { saveAgreementAction } from "../owners.actions";

export type Agreement = AgreementTerms & { agreementKey: string; propertyTitle: string };
interface Home {
  id: string;
  title: string;
  currency: string;
}
interface Unit {
  id: string;
  propertyId: string;
  name: string;
}

/**
 * What was agreed with an owner about a listing (spec 17 §17.1, AGR-1..4), for the portfolio manager
 * (spec 02). A change starts from the terms in force, only the fields of what is chosen are asked
 * for, and a month worked out with these terms stands beside them while they are typed.
 */
export function AgreementForm(p: {
  ownerId: string;
  homes: Home[];
  units: Unit[];
  /** The latest version of each agreement. */
  agreements: Agreement[];
  /** The first day of this month and of the next one. */
  thisMonth: string;
  nextMonth: string;
}) {
  const t = useTranslations("owners.agreement");
  const [key, setKey] = useState("");
  const changed = p.agreements.find((a) => a.agreementKey === key) ?? null;
  return (
    <div className="flex flex-col gap-5">
      {p.agreements.length > 0 ? (
        <Select
          label={t("which")}
          value={key}
          onChange={setKey}
          testId="agreement-which"
          description={changed ? t("changeHint") : undefined}
          className="max-w-xl"
          options={[
            { value: "", label: t("new") },
            ...p.agreements.map((a) => ({
              value: a.agreementKey,
              label: t("change", { listing: a.propertyTitle, n: a.version }),
            })),
          ]}
        />
      ) : null}
      <TermsForm key={key} {...p} changed={changed} />
    </div>
  );
}

function TermsForm({
  ownerId,
  homes,
  units,
  changed,
  thisMonth,
  nextMonth,
}: Parameters<typeof AgreementForm>[0] & { changed: Agreement | null }) {
  const t = useTranslations("owners.agreement");
  const to = useTranslations("owners");
  const tf = useTranslations("financials");
  const locale = useLocale();
  const [problem, action, saving] = useActionState(saveAgreementAction, null);
  const [propertyId, setPropertyId] = useState(changed?.propertyId ?? homes[0]?.id ?? "");
  const home = homes.find((h) => h.id === propertyId);
  const currency = changed?.currency ?? home?.currency ?? "EUR";
  const [v, setV] = useState(() => termFields(changed, currency));
  const set = (name: string) => (value: string) => setV((was) => ({ ...was, [name]: value }));
  const typed = (name: string, label: string, hint?: string) => (
    <Typed name={name} label={label} value={v[name] ?? ""} onChange={set(name)} hint={hint} />
  );
  const pick = (name: string, label: string, words: string, choices: readonly string[]) => (
    <Select
      label={label}
      name={name}
      value={v[name] ?? ""}
      onChange={set(name)}
      options={choices.map((c) => ({ value: c, label: capital(to(`${words}.${c}`), locale) }))}
    />
  );
  const rooms = units.filter((u) => u.propertyId === propertyId);
  const read = readTerms((k) => v[k] ?? "", currency);
  return (
    <form
      action={action}
      onSubmit={submitKept(action)}
      data-testid="agreement-form"
      className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]"
    >
      <div className="flex min-w-0 flex-col gap-6">
        <input type="hidden" name="ownerId" value={ownerId} />
        <input type="hidden" name="agreementKey" value={changed?.agreementKey ?? ""} />
        <Part title={t("where")}>
          {changed ? (
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-semibold">{to("property")}</p>
              <p className="py-2 text-sm">
                <bdi>{changed.propertyTitle}</bdi>
              </p>
              <input type="hidden" name="propertyId" value={propertyId} />
            </div>
          ) : (
            <Select
              label={to("property")}
              name="propertyId"
              value={propertyId}
              onChange={setPropertyId}
              options={homes.map((h) => ({ value: h.id, label: h.title }))}
            />
          )}
          <DateInput
            label={to("effectiveFrom")}
            name="effectiveFrom"
            required
            defaultValue={changed ? nextMonth : thisMonth}
            description={changed ? t("fromHint") : undefined}
          />
          {rooms.length > 1 ? (
            <fieldset key={propertyId} className="flex flex-wrap gap-x-5 gap-y-2 sm:col-span-2">
              <legend className="mb-1.5 text-sm font-semibold">{t("units")}</legend>
              {rooms.map((u) => (
                <Checkbox
                  key={u.id}
                  name="unitIds"
                  value={u.id}
                  defaultChecked={changed?.unitIds?.includes(u.id) ?? false}
                >
                  {u.name}
                </Checkbox>
              ))}
            </fieldset>
          ) : null}
        </Part>
        <Part title={t("earn")}>
          {pick("model", to("model"), "modelKind", TERM_CHOICES.model)}
          {v.model === "commission_pct" ? typed("commissionPct", t("commissionPct")) : null}
          {v.model === "fixed_fee" ? typed("fixedFee", t("fixedFee", { currency })) : null}
          {v.model === "guaranteed_rent"
            ? typed("guaranteedRent", t("guaranteedRent", { currency }), t("rentHint"))
            : null}
          {v.model === "tiered" ? (
            <>
              {typed("tier1Upto", t("tierUpto", { currency }))}
              {typed("tier1Rate", t("tierBelow"))}
              {typed("tier2Rate", t("tierAbove"), t("tierHint"))}
            </>
          ) : null}
          {v.model === "commission_pct" || v.model === "tiered"
            ? pick("commissionBasis", to("basis"), "basisLabel", TERM_CHOICES.commissionBasis)
            : null}
          {v.model === "guaranteed_rent" ? null : (
            <div className="flex flex-col gap-3 sm:col-span-2 sm:max-w-xs">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                <input
                  type="checkbox"
                  name="vatOnFee"
                  checked={v.vatOnFee === "on"}
                  onChange={(e) => set("vatOnFee")(e.target.checked ? "on" : "")}
                  className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
                />
                {t("vatOnFee")}
              </label>
              {v.vatOnFee === "on" ? typed("vatRate", t("vatRate")) : null}
            </div>
          )}
        </Part>
        <Part title={t("costs")} hint={t("costsHint")}>
          {pick("cleaningFees", t("cleaning"), "cleaningKind", TERM_CHOICES.cleaningFees)}
          {v.cleaningFees === "split" ? (
            typed("cleaningOwnerPct", to("cleaningOwnerPct"))
          ) : (
            <span className="hidden sm:block" />
          )}
          {EXPENSE_CATEGORIES.map((c) => {
            const category = tf(`category.${c}`);
            return (
              <div key={c} className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-2">
                <div className={v[`deductible_${c}`] === "marked_up" ? "" : "col-span-2"}>
                  {pick(`deductible_${c}`, category, "passThrough", TERM_CHOICES.passThrough)}
                </div>
                {v[`deductible_${c}`] === "marked_up" ? (
                  <span className="flex items-center gap-1.5 text-sm">
                    <Input
                      name={`markup_${c}`}
                      inputMode="decimal"
                      value={v[`markup_${c}`] ?? ""}
                      onChange={(e) => set(`markup_${c}`)(e.target.value)}
                      aria-label={to("markupFor", { category })}
                    />
                    <span aria-hidden="true">%</span>
                  </span>
                ) : null}
              </div>
            );
          })}
        </Part>
        <Part title={t("stays")}>
          {pick("ownerStays", t("staysAre"), "ownerStayKind", TERM_CHOICES.ownerStays)}
          {v.ownerStays === "free" ? null : typed("ownerStayNightly", t("nightly", { currency }))}
          {typed("ownerStayAllowanceNights", t("allowance"), t("allowanceHint"))}
        </Part>
        <Part title={t("payout")}>
          {pick("payoutFrequency", to("payoutSchedule"), "frequency", TERM_CHOICES.payoutFrequency)}
          {typed("payoutDay", t("payoutDay"))}
          {typed("payoutMinimum", t("payoutMinimum", { currency }), t("payoutMinimumHint"))}
          {typed("holdBackPct", t("holdBackPct"), t("holdBackHint"))}
        </Part>
      </div>
      <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-20">
        <Example read={read} currency={currency} guaranteed={v.model === "guaranteed_rent"} />
        {problem ? <Alert data-testid="agreement-problem">{t(`problem.${problem}`)}</Alert> : null}
        <div>
          <SubmitButton testId="save-agreement" disabled={saving}>
            {changed ? t("saveChange") : to("saveAgreement")}
          </SubmitButton>
        </div>
      </div>
    </form>
  );
}

function Part({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-2">
      <legend className="mb-2 font-display text-base font-semibold">{title}</legend>
      {hint ? <p className="-mt-1 text-sm text-muted sm:col-span-2">{hint}</p> : null}
      {children}
    </fieldset>
  );
}

function Typed(p: {
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint: string | undefined;
}) {
  const id = `agreement-${p.name}`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{p.label}</Label>
      <Input
        id={id}
        name={p.name}
        inputMode="decimal"
        autoComplete="off"
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        aria-describedby={p.hint ? `${id}-hint` : undefined}
      />
      {p.hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {p.hint}
        </p>
      ) : null}
    </div>
  );
}

/** A month under these terms, as the statement would have it. */
function Example({
  read,
  currency,
  guaranteed,
}: {
  read: ReturnType<typeof readTerms>;
  currency: string;
  guaranteed: boolean;
}) {
  const t = useTranslations("owners.agreement.example");
  const locale = useLocale();
  if ("problem" in read)
    return (
      <Frame title={t("title")}>
        <p className="text-sm text-muted">{t(`waits.${read.problem}`)}</p>
      </Frame>
    );
  const m = exampleMonth(read.terms, currency);
  const amount = (minor: number) => money(minor, currency, locale);
  const row = (key: string, label: string, minor: number) =>
    minor === 0 ? null : (
      <div key={key} className="flex items-baseline justify-between gap-4">
        <dt className="text-muted">{label}</dt>
        <dd className="shrink-0 tabular-nums">
          {signed(minor < 0 ? "−" : "+", amount(Math.abs(minor)), locale)}
        </dd>
      </div>
    );
  const held = m.totals.holdBackRetained;
  return (
    <Frame title={t("title")}>
      <p className="text-sm text-muted">
        {t("intro", {
          takings: amount(m.takingsMinor),
          percent: percentBps(m.channelBps, locale),
          cleaning: amount(m.cleaningMinor),
        })}
      </p>
      <dl className="mt-3 flex flex-col gap-1.5 text-sm" data-testid="agreement-example">
        {row("bookings", t("bookings"), m.totals.grossRevenue)}
        {row("channel", t("channel"), -m.totals.otaCommission)}
        {row("cleaning", t("cleaning"), m.totals.cleaning)}
        {row("fee", guaranteed ? t("rest") : t("fee"), -m.totals.managementFee)}
        {row("vat", t("vat"), -m.totals.feeVat)}
        <div className="mt-1 flex items-baseline justify-between gap-4 border-t border-border pt-2.5 font-semibold">
          <dt>{t("owner")}</dt>
          <dd className="shrink-0 font-display text-lg tabular-nums" data-testid="example-owner">
            {amount(m.totals.netDue + Math.abs(held))}
          </dd>
        </div>
      </dl>
      {held !== 0 ? (
        <p className="mt-2 text-xs text-muted">{t("held", { amount: amount(Math.abs(held)) })}</p>
      ) : null}
      {m.totals.payable === 0 && m.totals.netDue > 0 ? (
        <p className="mt-2 text-xs text-muted">{t("below")}</p>
      ) : null}
      {m.totals.netDue < 0 ? <p className="mt-2 text-xs text-muted">{t("owes")}</p> : null}
    </Frame>
  );
}

const Frame = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="rounded-card border border-border bg-surface-secondary p-4">
    <h3 className="mb-1 font-display text-sm font-semibold">{title}</h3>
    {children}
  </section>
);
