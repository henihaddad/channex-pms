import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { Dots } from "@/components/dots";
import { Card, Chip, cn, PageHeader, SubmitButton } from "@/components/ui";
import { day, money } from "@/lib/format";
import { guard } from "@/server/guard";
import { approveExpenseAction, listExpenses } from "../owners.actions";
import { ExpenseForm } from "./expense-form";
import { ReceiptButton } from "./receipt-button";

const STATES = ["submitted", "approved", "rejected"] as const;
const TONE = { submitted: "warning", approved: "success", rejected: "default" } as const;

export async function generateMetadata() {
  const t = await getTranslations("expenses");
  return { title: t("title") };
}

/**
 * Expenses (spec 17 §17.3): what was paid for a home, with the paper behind it. Whether the owner
 * pays follows the agreement, or a reason is given; approval comes before a statement (EXP-1).
 */
export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const state = STATES.find((s) => s === sp.state) ?? null;
  const [t, locale, messages, v] = await Promise.all([
    getTranslations("expenses"),
    getLocale(),
    getMessages(),
    guard(() => listExpenses({ state })),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("title")} description={t("hint")} />
      <NextIntlClientProvider locale={locale} messages={{ expenses: messages.expenses }}>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(300px,1fr)]">
          <Card>
            <nav className="mb-2 flex flex-wrap gap-2" aria-label={t("title")}>
              {[null, ...STATES].map((s) => (
                <Link
                  key={s ?? "all"}
                  href={s ? `/owners/expenses?state=${s}` : "/owners/expenses"}
                  aria-current={s === state ? "page" : undefined}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-sm",
                    s === state
                      ? "border-accent bg-selected font-semibold"
                      : "border-border-control hover:bg-surface-secondary",
                  )}
                >
                  {s ? t(`state.${s}`) : t("all")}
                </Link>
              ))}
            </nav>
            {v.rows.length === 0 ? (
              <p className="py-6 text-sm text-muted">{t(state ? "emptyState" : "empty")}</p>
            ) : null}
            <ul className="flex flex-col">
              {v.rows.map((e) => {
                const mine = v.fourEyes && e.submittedBy === v.me;
                const known = STATES.find((s) => s === e.state) ?? "submitted";
                return (
                  <li
                    key={e.id}
                    className="flex flex-col gap-2 border-t border-border py-3.5 text-sm first:border-t-0"
                    data-testid="expense-row"
                    data-state={e.state}
                    data-receipt={e.receipt ?? "none"}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex min-w-0 flex-col gap-1">
                        <p className="font-semibold text-foreground" dir="auto">
                          {e.description}
                        </p>
                        <p className="text-xs text-muted">
                          <Dots
                            parts={[
                              day(e.date, locale),
                              e.propertyTitle,
                              t(`category.${e.category}`),
                              e.vendor,
                            ]}
                          />
                        </p>
                        <p className="text-xs text-muted">
                          <Dots
                            parts={[
                              t(e.rebillable ? "forOwner" : "forYou"),
                              e.rebillReason,
                              e.statementId ? t("onStatement") : null,
                            ]}
                          />
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <p className="font-semibold tabular-nums">
                          {money(e.amountMinor, e.currency, locale)}
                        </p>
                        <Chip size="sm" color={TONE[known]}>
                          {t(`state.${known}`)}
                        </Chip>
                      </div>
                    </div>
                    {e.receipt === "lost" ? (
                      <p className="text-xs text-warning-soft-foreground">{t("receiptLost")}</p>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {e.receipt === "kept" ? (
                        <a
                          href={`/api/v1/expenses/${e.id}/receipt`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-accent hover:underline"
                          data-testid="receipt"
                        >
                          {t("receiptOpen")}
                        </a>
                      ) : (
                        <ReceiptButton id={e.id} propertyId={e.propertyId} />
                      )}
                      {e.state === "submitted" && !mine ? (
                        <May do="expense:approve">
                          <div className="flex gap-1.5">
                            {(["reject", "approve"] as const).map((decision) => (
                              <form key={decision} action={approveExpenseAction}>
                                <input type="hidden" name="id" value={e.id} />
                                <input type="hidden" name="propertyId" value={e.propertyId} />
                                <input type="hidden" name="decision" value={decision} />
                                <SubmitButton
                                  size="sm"
                                  variant={decision === "approve" ? "primary" : "secondary"}
                                  testId={`${decision}-expense`}
                                >
                                  {t(decision)}
                                </SubmitButton>
                              </form>
                            ))}
                          </div>
                        </May>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
          <Card title={t("newTitle")}>
            <ExpenseForm
              properties={v.properties}
              today={new Date().toISOString().slice(0, 10)}
              fourEyes={v.fourEyes}
            />
          </Card>
        </div>
      </NextIntlClientProvider>
    </div>
  );
}
