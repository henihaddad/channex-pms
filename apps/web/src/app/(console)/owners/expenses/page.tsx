import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import {
  Card,
  Chip,
  EmptyState,
  Field,
  Label,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
  pillClasses,
} from "@/components/ui";
import { CurrencyUnit, PropertyCurrency } from "@/components/currency-unit";
import { day, dotted, exactMoney } from "@/lib/format";
import { guard } from "@/server/guard";
import { EXPENSE_CATEGORIES } from "@/server/owners";
import { approveExpenseAction, createExpenseAction, listExpenses } from "../owners.actions";

export async function generateMetadata() {
  const t = await getTranslations("owners");
  return { title: t("expenses") };
}

const STATES = ["submitted", "approved", "rejected"] as const;
const TONE = { submitted: "warning", approved: "success", rejected: "default" } as const;

/**
 * Expenses (spec 17 §17.3): what was paid for a property, who bears it, and a second look before it
 * reaches a statement (EXP-1). Persona: the portfolio manager who reports to owners (spec 02).
 */
export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const state = STATES.find((s) => s === sp.state) ?? null;
  const [t, tf, locale, v] = await Promise.all([
    getTranslations("owners"),
    getTranslations("financials"),
    getLocale(),
    guard(() => listExpenses({ state })),
  ]);
  const category = (c: string) => (tf.has(`category.${c}`) ? tf(`category.${c}`) : c);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("expenses")}
        description={t("expense.intro")}
        actions={
          <LinkButton href="#new-expense" variant="primary" className="lg:hidden">
            {t("newExpense")}
          </LinkButton>
        }
      >
        <nav className="flex flex-wrap gap-2" aria-label={t("filter")}>
          {([null, ...STATES] as const).map((s) => (
            <Link
              key={s ?? "all"}
              href={s ? `/owners/expenses?state=${s}` : "/owners/expenses"}
              aria-current={state === s ? "page" : undefined}
              className={pillClasses(state === s)}
            >
              {s ? t(`expense.state.${s}`) : t("expense.all")}
            </Link>
          ))}
        </nav>
      </PageHeader>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Card>
          {v.rows.length === 0 ? (
            <EmptyState
              title={t(state ? "expense.noneHere" : "expense.none")}
              description={state ? undefined : t("expense.noneHint")}
            />
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {v.rows.map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 text-sm first:pt-0 last:pb-0"
                  data-testid="expense-row"
                  data-state={e.state}
                >
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="flex flex-wrap items-center gap-2">
                      <strong className="wrap-anywhere">{e.description}</strong>
                      <Chip size="sm" color={TONE[e.state as keyof typeof TONE] ?? "default"}>
                        {t(`expense.state.${e.state}`)}
                      </Chip>
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {dotted(
                        locale,
                        e.propertyTitle,
                        day(e.date, locale),
                        category(e.category),
                        e.vendor,
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {dotted(
                        locale,
                        t(e.rebillable ? "expense.ownerPays" : "expense.youPay"),
                        e.rebillReason,
                        t(e.receiptRef ? "receiptAttached" : "noReceipt"),
                        e.statementId ? t("onStatement") : null,
                      )}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <strong className="tabular-nums">
                      {exactMoney(e.amountMinor, e.currency, locale)}
                    </strong>
                    {e.state === "submitted" ? (
                      <div className="flex gap-2">
                        {(["approve", "reject"] as const).map((decision) => (
                          <form key={decision} action={approveExpenseAction}>
                            <input type="hidden" name="id" value={e.id} />
                            <input type="hidden" name="propertyId" value={e.propertyId} />
                            <input type="hidden" name="decision" value={decision} />
                            <SubmitButton
                              size="sm"
                              variant={decision === "approve" ? "primary" : "secondary"}
                              testId={`${decision}-expense`}
                              aria-label={`${t(decision)} ${e.description}`}
                            >
                              {t(decision)}
                            </SubmitButton>
                          </form>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card id="new-expense" title={t("newExpense")} className="scroll-mt-20">
          <PropertyCurrency properties={v.properties}>
            <form
              action={createExpenseAction}
              className="flex flex-col gap-4"
              data-testid="expense-form"
            >
              <Field
                label={t("description")}
                name="description"
                placeholder={t("expense.example")}
              />
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("amount")} name="amount" unit={<CurrencyUnit />} />
                <Field
                  label={t("date")}
                  name="date"
                  type="date"
                  defaultValue={new Date().toISOString().slice(0, 10)}
                />
              </div>
              <Select label={t("property")} name="propertyId">
                {v.properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </Select>
              <div className="grid grid-cols-2 gap-3">
                <Select label={t("category")} name="category" defaultValue="maintenance">
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {category(c)}
                    </option>
                  ))}
                </Select>
                <Field label={t("vendor")} name="vendor" required={false} />
              </div>
              <Select label={t("expense.whoPays")} name="payer" defaultValue="agreement">
                <option value="agreement">{t("expense.asAgreed")}</option>
                <option value="owner">{t("expense.ownerPays")}</option>
                <option value="manager">{t("expense.youPay")}</option>
              </Select>
              <Field
                label={t("expense.why")}
                name="rebillReason"
                required={false}
                description={t("expense.whyHint")}
              />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="receipt">{t("receipt")}</Label>
                <input
                  id="receipt"
                  type="file"
                  name="receipt"
                  accept="image/*,application/pdf"
                  className="block w-full text-sm"
                />
              </div>
              {v.fourEyes ? <p className="text-xs text-muted">{t("fourEyesOn")}</p> : null}
              <SubmitButton testId="create-expense">{t("submitExpense")}</SubmitButton>
            </form>
          </PropertyCurrency>
        </Card>
      </div>
    </div>
  );
}
