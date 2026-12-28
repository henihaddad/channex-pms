import { getLocale, getTranslations } from "next-intl/server";
import {
  Alert,
  Card,
  Chip,
  ConfirmSubmit,
  Field,
  Label,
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
import { CloseAccount, ClosingNotice } from "./closing";
import { HostedCardButton, SaveHostedCard } from "./hosted-card";
import { arrow, colon, dayMonth, dayThere, exactMoney, moment, percent } from "@/lib/format";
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
  const selling = v.hosted && v.state !== "offboarding";
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      {!v.hosted ? <Alert tone="success">{t("selfHosted")}</Alert> : null}
      {v.purgedOn ? <ClosingNotice purgedOn={v.purgedOn} /> : null}
      {kept && !v.purgedOn ? <Alert tone="success">{t("closing.kept")}</Alert> : null}
      {v.state === "suspended" ? <Alert>{t("suspended")}</Alert> : null}
      {v.state === "expired" ? <Alert>{t("expired")}</Alert> : null}
      {sub?.paymentFailedOn ? (
        <Alert>
          <span data-testid="dunning-notice">{t("dunning", { date: sub.paymentFailedOn })}</span>
        </Alert>
      ) : null}
      {v.quota.exceeded ? (
        <Alert>
          <span data-testid="quota-exceeded">{t("quotaExceeded", { what: v.quota.exceeded })}</span>
        </Alert>
      ) : null}
      {v.quota.warnings.map((w) => (
        <p key={w} className="text-xs text-warning-soft-foreground">
          {t("quotaWarning", { what: w })}
        </p>
      ))}
      {selling ? (
        <Card data-testid="billing-plan" data-state={v.state}>
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            <span>
              {t("currentPlan")}
              {colon(locale)}
              {sub ? sub.plan.name : t("noPlan")}
            </span>
            <Chip data-testid="tenant-state">{t(`states.${v.state}`)}</Chip>
          </h2>
          {sub?.trialEndsOn && v.state === "trial" ? (
            <p className="text-xs text-muted">{t("trialEnds", { date: sub.trialEndsOn })}</p>
          ) : null}
          {sub?.cancelAtPeriodEnd ? (
            <p className="text-xs text-danger">{t("cancelled", { date: sub.periodTo })}</p>
          ) : null}
          <form action={choosePlanAction} className="mt-3 space-y-3" data-testid="plan-form">
            <div className="grid gap-3 sm:grid-cols-3">
              {v.plans.map((p) => (
                <Label key={p.key} data-testid="plan-card" data-plan={p.key}>
                  <input
                    type="radio"
                    name="planKey"
                    value={p.key}
                    defaultChecked={sub ? sub.plan.key === p.key : p.key === "growth"}
                    data-testid={`plan-radio-${p.key}`}
                  />{" "}
                  <strong>{p.name}</strong>
                  <p className="text-xs text-muted">
                    {exactMoney(p.tiers[0]!.unitMinor, p.currency, locale)} {t("perUnit")}
                  </p>
                  <ul className="mt-1 text-xs text-muted">
                    {p.tiers.map((tier) => (
                      <li key={tier.fromUnits}>
                        {t("from", { n: tier.fromUnits })}:{" "}
                        {exactMoney(tier.unitMinor, p.currency, locale)}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-muted">
                    {t("annual", { pct: off(p.annualDiscountBps) })} ·{" "}
                    {p.addOns
                      .map((a) => `${a.name} ${exactMoney(a.monthlyMinor, p.currency, locale)}`)
                      .join(", ")}
                  </p>
                </Label>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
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
            <div className="flex flex-wrap gap-4 text-xs">
              <Label>
                <input type="checkbox" name="annual" defaultChecked={sub?.annual} />{" "}
                {t("annual", { pct: off(1500) })}
              </Label>
              <Label>
                <input
                  type="checkbox"
                  name="addOn"
                  value="priority_support"
                  defaultChecked={sub?.addOns.includes("priority_support")}
                />{" "}
                {t("prioritySupport")}
              </Label>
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
          <dl className="mt-1 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <dt>{t("today")}</dt>
            <dd data-testid="usage-units">{v.usage.activeUnits}</dd>
            <dt>{t("peak")}</dt>
            <dd data-testid="usage-peak">{v.peak}</dd>
            <dt>{t("properties")}</dt>
            <dd>{v.usage.properties}</dd>
            <dt>{t("users")}</dt>
            <dd>{v.usage.users}</dd>
          </dl>
        </Card>
      ) : null}
      {v.hosted ? (
        <Card title={t("invoices")}>
          <Table className="mt-1" data-testid="invoices">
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
                  <Td>
                    {i.periodFrom} {arrow(locale)} {i.periodTo}
                  </Td>
                  <Td className="text-end">{exactMoney(i.totalMinor, i.currency, locale)}</Td>
                  <Td>{i.state}</Td>
                  <Td className="text-end">
                    <details>
                      <summary className="cursor-pointer text-xs underline">{t("explain")}</summary>
                      <p className="text-xs">
                        {t("peakBilled", {
                          n: String((i.draft as { peakUnits?: number }).peakUnits ?? 0),
                        })}
                      </p>
                      <ul className="text-xs">
                        {(
                          (
                            i.draft as {
                              lines?: Array<{
                                key: string;
                                description: string;
                                amountMinor: number;
                              }>;
                            }
                          ).lines ?? []
                        ).map((l) => (
                          <li key={l.key}>
                            {l.description}
                            {colon(locale)}
                            {exactMoney(l.amountMinor, i.currency, locale)}
                          </li>
                        ))}
                        <li>
                          {(i.draft as { vat?: { note: string } }).vat?.note}:{" "}
                          {exactMoney(i.vatMinor, i.currency, locale)}
                        </li>
                      </ul>
                      {i.pdfUrl ? (
                        <a className="text-xs underline" href={i.pdfUrl}>
                          {t("pdf")}
                        </a>
                      ) : null}
                    </details>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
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
              <span>{moment(e.createdAt, v.timezone, locale)}</span>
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
                  ? t("exportUntil", {
                      day: dayMonth(dayThere(new Date(e.expiresAt), v.timezone), locale),
                    })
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
              body={t("cancelBody", { date: sub.periodTo })}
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
      {v.state !== "offboarding" && !v.sample ? <CloseAccount name={v.name} /> : null}
    </div>
  );
}
