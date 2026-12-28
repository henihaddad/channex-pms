import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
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
import { myRights } from "@/server/my-rights";
import { HostedCardButton, SaveHostedCard } from "./hosted-card";
import {
  day,
  dayInWords,
  fromTo,
  instant,
  longDate,
  longMoment,
  money,
  percent,
} from "@/lib/format";
import {
  attachCardAction,
  cancelSubscriptionAction,
  choosePlanAction,
  leavePlatformAction,
  loadBilling,
  requestExportAction,
  stayAction,
} from "./billing.actions";

export async function generateMetadata() {
  const t = await getTranslations("billing");
  return { title: t("title") };
}

const STATE_TONE = {
  trial: "info",
  active: "success",
  past_due: "warning",
  suspended: "danger",
  expired: "danger",
  offboarding: "warning",
} as const;

/**
 * Plan, usage, invoices, export and leaving (spec 12 §12.3, §12.5). Self-hosted sees export only.
 * Whoever may read the bills but not decide about them (finance) sees no button that would refuse.
 */
export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ card?: string }>;
}) {
  const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null;
  // ADR-0014: with Whop the card is added on Whop's page; with no processor it cannot be added
  const processor = (await container()).billing.kind;
  const cardParam = (await searchParams).card;
  const cardReturn = cardParam === "saved";
  const [t, locale, v, rights] = await Promise.all([
    getTranslations("billing"),
    getLocale(),
    guard(() => loadBilling()),
    myRights(),
  ]);
  const manages = rights.may("billing:manage");
  const off = (bps: number) => percent(bps / 10_000, { locale });
  const kb = (bytes: number) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit: "kilobyte",
      maximumFractionDigits: 0,
    }).format(bytes / 1024);
  const sub = v.subscription;
  const leaving = { org: v.leaving.org, date: longDate(v.leaving.until, locale) };
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      {!v.hosted ? <Alert tone="success">{t("selfHosted")}</Alert> : null}
      {v.state === "offboarding" ? (
        <Card title={t("leavingTitle")} data-testid="leaving">
          <p className="text-sm">{t("leavingBody", leaving)}</p>
          {v.leaving.channels > 0 ? (
            <p className="text-sm">
              {t("leavingChannels", { n: v.leaving.channels })}{" "}
              <Link href="/channels" className="font-medium underline">
                {t("leavingChannelsLink")}
              </Link>
            </p>
          ) : null}
          <p className="text-sm text-muted">{t("leavingExport")}</p>
          {manages ? (
            <form action={stayAction}>
              <SubmitButton testId="stay">{t("stay")}</SubmitButton>
            </form>
          ) : null}
        </Card>
      ) : null}
      {sub?.paymentFailedOn ? (
        <Alert>
          <span data-testid="dunning-notice">
            {t("dunning", { date: dayInWords(sub.paymentFailedOn, locale) })}
          </span>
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
      {v.hosted ? (
        <Card data-testid="billing-plan" data-state={v.state}>
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            {t("currentPlan")}: {sub ? sub.plan.name : t("noPlan")}{" "}
            <span data-testid="tenant-state" data-state={v.state}>
              <Chip size="sm" color={STATE_TONE[v.state]}>
                {t(`states.${v.state}`)}
              </Chip>
            </span>
          </h2>
          {sub?.trialEndsOn && v.state === "trial" ? (
            <p className="text-xs text-muted">
              {t("trialEnds", { date: longDate(sub.trialEndsOn, locale) })}
            </p>
          ) : null}
          {sub?.cancelAtPeriodEnd ? (
            <p className="text-xs text-danger">
              {t("cancelled", { date: longDate(sub.periodTo, locale) })}
            </p>
          ) : null}
          {manages ? (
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
                      {money(p.tiers[0]!.unitMinor, p.currency, locale)} {t("perUnit")}
                    </p>
                    <ul className="mt-1 text-xs text-muted">
                      {p.tiers.map((tier) => (
                        <li key={tier.fromUnits}>
                          {t("from", { n: tier.fromUnits })}:{" "}
                          {money(tier.unitMinor, p.currency, locale)}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1 text-xs text-muted">
                      {t("annual", { pct: off(p.annualDiscountBps) })} ·{" "}
                      {p.addOns
                        .map((a) => `${a.name} ${money(a.monthlyMinor, p.currency, locale)}`)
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
          ) : (
            <p className="text-sm text-muted" data-testid="billing-reader">
              {t("onlyOwner", { org: v.leaving.org })}
            </p>
          )}
        </Card>
      ) : null}
      {v.hosted && sub ? (
        <Card title={t("paymentMethod")}>
          <p className="text-sm" data-testid="payment-method">
            {sub.paymentMethod
              ? `${sub.paymentMethod.brand} •••• ${sub.paymentMethod.last4}`
              : t("noMethod")}
          </p>
          {!manages ? null : processor === "whop" ? (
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
                  <Td>{fromTo(day(i.periodFrom, locale), day(i.periodTo, locale), locale)}</Td>
                  <Td className="text-end">{money(i.totalMinor, i.currency, locale)}</Td>
                  <Td>{t(i.state === "paid" ? "paid" : "open")}</Td>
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
                            {l.description}: {money(l.amountMinor, i.currency, locale)}
                          </li>
                        ))}
                        <li>
                          {(i.draft as { vat?: { note: string } }).vat?.note}:{" "}
                          {money(i.vatMinor, i.currency, locale)}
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
        {rights.may("export:execute") ? (
          <form action={requestExportAction} className="mt-2">
            <SubmitButton variant="secondary" testId="request-export">
              {t("requestExport")}
            </SubmitButton>
          </form>
        ) : null}
        <ul className="mt-2 text-sm" data-testid="exports">
          {v.exports.map((e) => (
            <li key={e.id} data-testid="export-row" data-state={e.state}>
              {longMoment(instant(e.createdAt), "UTC", locale)} UTC ·{" "}
              {e.state === "ready" ? t("exportReady") : t("exportRequested")}
              {e.state === "ready" ? (
                <a
                  className="ms-2 underline"
                  href={`/api/v1/exports/${e.id}`}
                  data-testid="download-export"
                >
                  {t("downloadSize", { size: kb(e.bytes ?? 0) })}
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      {v.hosted && manages && sub && !sub.cancelAtPeriodEnd ? (
        <Card title={t("cancel")}>
          <p className="text-xs text-muted">{t("cancelHint")}</p>
          <form action={cancelSubscriptionAction} className="mt-2">
            <ConfirmSubmit
              size="md"
              title={t("cancelTitle")}
              body={t("cancelBody", { date: longDate(sub.periodTo, locale) })}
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
      {v.state !== "offboarding" && rights.may("org:delete") ? (
        <Card title={t("leave")}>
          <p className="text-xs text-muted">{t("leaveHint")}</p>
          <form action={leavePlatformAction} className="mt-2">
            <ConfirmSubmit
              size="md"
              title={t("leaveTitle")}
              body={t("leaveBody", leaving)}
              confirmLabel={t("leaveConfirm")}
              cancelLabel={t("leaveCancel")}
              pendingLabel={t("leaving")}
              testId="leave-platform"
            >
              {t("leaveConfirm")}
            </ConfirmSubmit>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
