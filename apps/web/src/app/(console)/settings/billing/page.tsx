import type { QuotaMeter } from "@pms/core";
import { getLocale, getTranslations } from "next-intl/server";
import {
  Alert,
  Card,
  Checkbox,
  Chip,
  ConfirmSubmit,
  Facts,
  Field,
  SectionTitle,
  SubmitButton,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui";
import { guard } from "@/server/guard";
import { CardField } from "@/components/card-field";
import { container } from "@/server/container";
import { HostedCardButton, SaveHostedCard } from "./hosted-card";
import { addDays } from "@/components/calendar-shared";
import { accountState } from "@/lib/account-state";
import {
  colon,
  dateThere,
  dayMonth,
  dayMonthYear,
  exactMoney,
  listed,
  moment,
  percent,
  shortStay,
} from "@/lib/format";
import { CloseAccount, ClosingNotice } from "./closing";
import { InvoiceLines } from "./invoice-lines";
import {
  attachCardAction,
  cancelSubscriptionAction,
  choosePlanAction,
  loadBilling,
  requestExportAction,
} from "./billing.actions";

export async function generateMetadata() {
  const t = await getTranslations("billing");
  return { title: t("title") };
}

/** Plan, usage, invoices, export and leaving (spec 12 §12.3, §12.5). Self-hosted sees export only. */
export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ card?: string; kept?: string }>;
}) {
  const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null;
  // ADR-0014: with Whop the card is added on Whop's page; with no processor it cannot be added
  const processor = (await container()).billing.kind;
  const { card: cardParam, kept } = await searchParams;
  const cardReturn = cardParam === "saved";
  const t = await getTranslations("billing");
  const to = await getTranslations("org.states");
  const paying = await getTranslations("paying");
  const locale = await getLocale();
  const v = await guard(() => loadBilling());
  const off = (bps: number) => percent(bps / 10_000, { locale });
  const kb = (bytes: number) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit: "kilobyte",
      maximumFractionDigits: 0,
    }).format(bytes / 1024);
  const sub = v.subscription;
  // a closing account has nothing to buy: what counts is until when, and taking the data along
  const selling = v.hosted && v.deletedOn === null;
  const over = v.meters.filter((m) => m.used > m.limit);
  const near = v.meters.filter((m) => m.used <= m.limit);
  const meters = (list: QuotaMeter[]) =>
    listed(
      list.map((m) => t(`meter.${m.what}`, { used: m.used, limit: m.limit })),
      locale,
    );
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      {!v.hosted ? <Alert tone="success">{t("selfHosted")}</Alert> : null}
      {v.deletedOn ? <ClosingNotice on={v.deletedOn} mayKeep={v.mayClose} /> : null}
      {kept && !v.deletedOn ? (
        <Alert tone="success" data-testid="account-kept">
          {t("closing.kept")}
        </Alert>
      ) : null}
      {sub?.paymentFailedOn ? (
        <Alert>
          <span data-testid="dunning-notice">
            {t("dunning", { date: dayMonthYear(sub.paymentFailedOn, locale) })}
          </span>
        </Alert>
      ) : null}
      {over.length > 0 ? (
        <Alert>
          <span data-testid="quota-exceeded">{t("quotaExceeded", { what: meters(over) })}</span>
        </Alert>
      ) : null}
      {near.length > 0 ? (
        <Alert tone="warning">{t("quotaWarning", { what: meters(near) })}</Alert>
      ) : null}
      {selling ? (
        <Card data-testid="billing-plan" data-state={v.state}>
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            {t("currentPlan")}
            {colon(locale)}
            {sub ? sub.plan.name : t("noPlan")}
            <Chip
              size="sm"
              color={v.state === "active" ? "success" : v.state === "trial" ? "accent" : "warning"}
              data-testid="tenant-state"
              data-state={v.state}
            >
              {accountState(v.state, to)}
            </Chip>
          </h2>
          {sub?.trialEndsOn && v.state === "trial" ? (
            <p className="mt-1 text-sm text-muted">
              {t("trialEnds", { date: dayMonthYear(sub.trialEndsOn, locale) })}
            </p>
          ) : null}
          {sub?.cancelAtPeriodEnd ? (
            <p className="mt-1 text-sm text-danger">
              {t("cancelled", { date: dayMonthYear(sub.periodTo, locale) })}
            </p>
          ) : null}
          <form action={choosePlanAction} className="mt-4 space-y-4" data-testid="plan-form">
            <div className="grid gap-3 sm:grid-cols-3">
              {v.plans.map((p) => (
                <label
                  key={p.key}
                  className="flex cursor-pointer flex-col gap-2 rounded-card border border-border p-4 text-sm has-checked:border-accent has-checked:bg-accent-soft/40"
                  data-testid="plan-card"
                  data-plan={p.key}
                >
                  <span className="flex items-center gap-2 text-[15px] font-semibold">
                    <input
                      type="radio"
                      name="planKey"
                      value={p.key}
                      defaultChecked={sub ? sub.plan.key === p.key : p.key === "growth"}
                      data-testid={`plan-radio-${p.key}`}
                    />
                    {p.name}
                  </span>
                  <span>
                    <strong className="text-lg tabular-nums">
                      {exactMoney(p.tiers[0]!.unitMinor, p.currency, locale)}
                    </strong>{" "}
                    <span className="text-muted">{t("perUnit")}</span>
                  </span>
                  <span className="flex flex-col gap-0.5 text-xs text-muted">
                    {p.tiers.slice(1).map((tier) => (
                      <span key={tier.fromUnits}>
                        {t("from", { n: tier.fromUnits })}
                        {colon(locale)}
                        {exactMoney(tier.unitMinor, p.currency, locale)}
                      </span>
                    ))}
                    <span>{t("annual", { pct: off(p.annualDiscountBps) })}</span>
                    {p.addOns.map((a) => (
                      <span key={a.key}>
                        {a.key === "priority_support" ? t("prioritySupport") : a.name}
                        {colon(locale)}
                        {exactMoney(a.monthlyMinor, p.currency, locale)}
                      </span>
                    ))}
                  </span>
                </label>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field
                label={t("billingName")}
                name="billingName"
                defaultValue={sub?.billingName ?? ""}
              />
              <Field
                label={t("billingEmail")}
                name="billingEmail"
                type="email"
                defaultValue={sub?.billingEmail ?? ""}
              />
              <Field
                label={t("vatId")}
                name="vatId"
                required={false}
                defaultValue={sub?.vatId ?? ""}
              />
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <Checkbox name="annual" defaultChecked={sub?.annual ?? false}>
                {t("annual", { pct: off(1500) })}
              </Checkbox>
              <Checkbox
                name="addOn"
                value="priority_support"
                defaultChecked={sub?.addOns.includes("priority_support") ?? false}
              >
                {t("prioritySupport")}
              </Checkbox>
            </div>
            <SubmitButton testId="choose-plan">
              {sub ? t("changePlan") : t("subscribe")}
            </SubmitButton>
          </form>
        </Card>
      ) : null}
      {selling && sub ? (
        <Card title={t("paymentMethod")}>
          <p className="text-sm" data-testid="payment-method">
            {sub.paymentMethod
              ? `${sub.paymentMethod.brand} •••• ${sub.paymentMethod.last4}`
              : t("noMethod")}
          </p>
          {processor === "whop" ? (
            <div className="mt-2 flex flex-col gap-2">
              <p className="text-xs text-muted">{t("hostedCardHint")}</p>
              {cardParam === "failed" ? <Alert>{t("cardNotSaved")}</Alert> : null}
              {cardReturn ? (
                <form id="attach-card-form" action={attachCardAction}>
                  <input type="hidden" name="cardToken" value="hosted" />
                  <p className="text-sm" role="status" data-testid="saving-card">
                    {t("savingCard")}
                  </p>
                  <SaveHostedCard formId="attach-card-form" />
                </form>
              ) : (
                <HostedCardButton
                  label={sub.paymentMethod ? t("replaceCardHosted") : t("addCardHosted")}
                  busyLabel={t("openingCardPage")}
                  errorLabel={t("cardError")}
                />
              )}
            </div>
          ) : processor === "unconfigured" ? (
            <p className="mt-2 text-xs text-muted" data-testid="card-unavailable">
              {t("cardUnavailable")}
            </p>
          ) : (
            <form
              id="attach-card-form"
              action={attachCardAction}
              className="mt-2 flex items-end gap-2"
            >
              <div className="min-w-0 flex-1">
                <CardField
                  formId="attach-card-form"
                  name="cardToken"
                  label={t("cardToken")}
                  hint={t("cardHint")}
                  publishableKey={publishableKey}
                  errorLabel={t("cardError")}
                  loadError={paying("noCardField")}
                  loadAgain={paying("loadAgain")}
                  setupUrl="/api/v1/billing/card-setup"
                />
              </div>
              <SubmitButton testId="attach-card">{t("attachCard")}</SubmitButton>
            </form>
          )}
        </Card>
      ) : null}
      {v.hosted ? (
        <Card title={t("usage")}>
          <Facts
            className="sm:grid-cols-[fit-content(45%)_minmax(0,1fr)_fit-content(45%)_minmax(0,1fr)]"
            items={[
              [
                t("today"),
                <span key="u" data-testid="usage-units">
                  {v.usage.activeUnits}
                </span>,
              ],
              [
                t("peak"),
                <span key="p" data-testid="usage-peak">
                  {v.peak}
                </span>,
              ],
              [t("properties"), v.usage.properties],
              [t("users"), v.usage.users],
            ]}
          />
        </Card>
      ) : null}
      {v.hosted ? (
        <Card title={t("invoices")}>
          {v.invoices.length === 0 ? (
            <p className="text-sm text-muted">{t("noInvoices")}</p>
          ) : (
            <Table className="mt-1" data-testid="invoices" cards="phone">
              <THead>
                <Tr>
                  <Th>{t("period")}</Th>
                  <Th className="text-end">{t("total")}</Th>
                  <Th>{t("status")}</Th>
                  <Th />
                </Tr>
              </THead>
              <TBody>
                {v.invoices.map((i) => (
                  <Tr key={i.id} data-testid="invoice-row" data-state={i.state}>
                    <Td card="title">{shortStay(i.periodFrom, addDays(i.periodTo, -1), locale)}</Td>
                    <Td className="text-end tabular-nums" card="aside">
                      {exactMoney(i.totalMinor, i.currency, locale)}
                    </Td>
                    <Td card="meta">
                      {t.has(`invoiceState.${i.state}`) ? t(`invoiceState.${i.state}`) : i.state}
                    </Td>
                    <Td className="text-end" card="wide">
                      <InvoiceLines invoice={i} />
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      ) : null}
      <Card title={t("export")}>
        <p className="text-xs text-muted">{v.hosted ? t("exportHint") : t("selfHostedExport")}</p>
        <form action={requestExportAction} className="mt-2">
          <SubmitButton variant="secondary" testId="request-export">
            {t("requestExport")}
          </SubmitButton>
        </form>
        <ul className="mt-2 text-sm" data-testid="exports">
          {v.exports.map((e) => (
            <li
              key={e.id}
              data-testid="export-row"
              data-state={e.state}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1"
            >
              <span>{moment(e.createdAt, locale, v.zone)}</span>
              {e.state === "ready" ? (
                <a
                  className="underline"
                  href={`/api/v1/exports/${e.id}`}
                  data-testid="download-export"
                >
                  {t("downloadSize", { size: kb(e.bytes ?? 0) })}
                </a>
              ) : null}
              <span className="text-muted">
                {e.state === "ready" && e.expiresAt
                  ? t("exportUntil", { day: dayMonth(dateThere(e.expiresAt, v.zone), locale) })
                  : t(e.state === "expired" ? "exportExpired" : "exportRequested")}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      {selling && sub && !sub.cancelAtPeriodEnd ? (
        <Card title={t("cancel")}>
          <p className="text-xs text-muted">{t("cancelHint")}</p>
          <form action={cancelSubscriptionAction} className="mt-2">
            <ConfirmSubmit
              size="md"
              title={t("cancelTitle")}
              body={t("cancelBody", { date: dayMonthYear(sub.periodTo, locale) })}
              confirmLabel={t("cancel")}
              cancelLabel={t("keepSubscription")}
              pendingLabel={t("cancelling")}
              testId="cancel-subscription"
            >
              {t("cancel")}
            </ConfirmSubmit>
          </form>
        </Card>
      ) : null}
      {v.deletedOn === null && v.mayClose ? <CloseAccount name={v.name} paying={v.hosted} /> : null}
    </div>
  );
}
