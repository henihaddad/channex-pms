import { getLocale, getTranslations } from "next-intl/server";
import type { RuleSimulation } from "@pms/core";
import { Alert, Card, LinkButton, PageHeader, SubmitButton } from "@/components/ui";
import { minorToDecimal } from "@/lib/amounts";
import { arrow, money, signedPercent } from "@/lib/format";
import {
  curveChanges,
  groupByReason,
  runChanges,
  type NightChange,
  type ReasonGroup,
  type Spread,
} from "@/lib/smart-pricing";
import { guard } from "@/server/guard";
import { listingPricing, lookBack, type ListingPricing } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";
import { ModeSwitch } from "../../mode-switch";
import { Notice, Runs } from "../../parts";
import { PriceChart } from "../../price-chart";
import { applyRulesAction, keepNightsAction } from "../../rules.actions";
import { listWords, nightsWords } from "@/lib/nights";
import { agoWords, estimate } from "../../words";
import { LimitsForm } from "./limits-form";

const load = withPermission<[string], ListingPricing & { back: RuleSimulation | null }>(
  "yield_rule:read",
  { scope: "property", resolveScope: (id) => ({ kind: "property", id }), audit: false },
  async (ctx, id) => ({ ...(await listingPricing(ctx, id)), back: await lookBack(ctx, id) }),
);

export async function generateMetadata() {
  const t = await getTranslations("priceRules");
  return { title: t("title") };
}

/**
 * One listing under the price rules (spec 06 §6.5, YR-4): what they change and why, the limits
 * they keep to, what they would have done to the last 90 days, and the way back.
 */
export default async function ListingPricingPage({
  params,
  searchParams,
}: {
  params: Promise<{ propertyId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ propertyId }, query, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("priceRules"),
    getLocale(),
  ]);
  const view = await guard(() => load(propertyId));
  const { currency } = view.property;
  const inPlace = view.plans.flatMap((p) => curveChanges(p.id, p.curve));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={view.property.title}
        crumb={[{ href: "/calendar/rules", label: t("title") }, { label: view.property.title }]}
        tabs={false}
        actions={
          <ModeSwitch
            of={{ propertyId }}
            mode={view.mode}
            name={view.property.title}
            priced={view.mode === "off" ? 0 : inPlace.length}
            back="listing"
          />
        }
      />
      <Notice query={query} />
      <Changes view={view} inPlace={inPlace} locale={locale} />
      <Card title={t("chart.title")} className="flex flex-col gap-8">
        {view.plans.map((p) => (
          <div key={p.id}>
            {view.plans.length > 1 ? (
              <h3 className="mb-2 font-sans text-sm font-semibold">{p.title}</h3>
            ) : null}
            <PriceChart nights={p.curve} currency={currency} height={220} />
          </div>
        ))}
      </Card>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card
          id="limits"
          title={t("listing.limitsTitle")}
          description={t("listing.limitsLead")}
          className="scroll-mt-6"
        >
          <LimitsForm
            // the fields start again from what is stored once a save comes back
            key={view.plans.map((p) => `${p.floorMinor}-${p.ceilingMinor}`).join()}
            propertyId={propertyId}
            currency={currency}
            plans={view.plans.map((p) => ({
              id: p.id,
              title: p.title,
              lowest: minorToDecimal(p.floorMinor, currency),
              highest: minorToDecimal(p.ceilingMinor, currency),
              listingLowest: minorToDecimal(p.listingFloorMinor, currency),
              listingHighest: minorToDecimal(p.listingCeilingMinor, currency),
            }))}
          />
        </Card>
        <LookBack back={view.back} currency={currency} locale={locale} />
      </div>
      {view.runs.length > 0 ? (
        <Card title={t("listing.runsTitle")} description={t("runs.undoHint")}>
          <Runs runs={view.runs} back="listing" />
        </Card>
      ) : null}
    </div>
  );
}

/**
 * Where the listing stands. On automatic: what the rules do now, against the host's own prices.
 * Otherwise: what they would write, against the prices on sale, to apply or to turn down.
 */
async function Changes({
  view,
  inPlace,
  locale,
}: {
  view: ListingPricing;
  inPlace: readonly NightChange[];
  locale: string;
}) {
  const t = await getTranslations("priceRules.listing");
  const { currency, id } = view.property;
  if (!view.hasRules)
    return (
      <Alert tone="default" title={t("noRules")}>
        <LinkButton href="/calendar/rules/new" size="sm" className="mt-2">
          {t("firstRule")}
        </LinkButton>
      </Alert>
    );
  const auto = view.mode === "auto";
  const reasons = groupByReason(auto ? inPlace : runChanges(view.changes));
  const count = reasons.reduce((n, r) => n + r.nights, 0);
  const uplift = reasons.reduce((n, r) => n + r.upliftMinor, 0);
  const lead = !auto
    ? t(view.mode)
    : view.lastRunAt
      ? t("auto", { when: agoWords(view.lastRunAt, new Date(), locale) })
      : t("autoSoon");
  const worth = t(auto ? "doingLead" : "changesLead", {
    amount: estimate(uplift, currency, locale),
  });
  const planTitle = new Map(view.plans.map((p) => [p.id, p.title]));
  return (
    <Card
      title={
        auto ? t("doing", { n: count }) : count > 0 ? t("changes", { n: count }) : t("upToDate")
      }
      description={count > 0 ? `${lead} ${worth}` : lead}
      actions={
        view.mode === "suggest" && count > 0 ? (
          <form action={applyRulesAction}>
            <input type="hidden" name="propertyId" value={id} />
            <SubmitButton pendingLabel={t("applying")} testId="apply-prices">
              {t("apply")}
            </SubmitButton>
          </form>
        ) : null
      }
      data-testid="rule-changes"
    >
      {count === 0 ? null : (
        <form action={keepNightsAction}>
          <input type="hidden" name="propertyId" value={id} />
          <ul className="flex flex-col divide-y divide-border">
            {reasons.map((r) => (
              <Reason
                key={r.names.join()}
                reason={r}
                planTitle={planTitle}
                currency={currency}
                locale={locale}
                keep={!auto}
              />
            ))}
          </ul>
        </form>
      )}
    </Card>
  );
}

/** One reason with its nights folded under it: "Weekends, 64 nights, +12%, +€873 if they sell". */
async function Reason({
  reason: r,
  planTitle,
  currency,
  locale,
  keep,
}: {
  reason: ReasonGroup;
  planTitle: ReadonlyMap<string, string>;
  currency: string;
  locale: string;
  /** Offer "Keep mine" on each line: only while the host's price is still the one on sale. */
  keep: boolean;
}) {
  const t = await getTranslations("priceRules");
  const amount = (s: Spread) =>
    s.low === s.high
      ? money(s.low, currency, locale)
      : `${money(s.low, currency, locale)} – ${money(s.high, currency, locale)}`;
  return (
    <li>
      <details className="group" data-testid="change-reason">
        <summary className="grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-3 text-sm tabular-nums sm:grid-cols-[auto_minmax(0,1fr)_7rem_5rem_11rem] [&::-webkit-details-marker]:hidden">
          <span
            aria-hidden="true"
            className="text-xs text-muted transition-transform group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:scale-x-100"
          >
            ▶
          </span>
          <span className="font-semibold">
            {r.names.length > 0 ? listWords(r.names, locale) : t("listing.ownPrice")}
          </span>
          <span className="text-end text-muted">{t("nightCount", { n: r.nights })}</span>
          <span className="col-start-2 sm:col-start-auto sm:text-end">
            {signedPercent(r.changeBps, locale)}
          </span>
          <span className="text-end text-muted">
            {t("listings.ifSold", { amount: estimate(r.upliftMinor, currency, locale) })}
          </span>
        </summary>
        <ul className="mb-3 flex flex-col divide-y divide-border rounded-control bg-surface-secondary px-4 text-[13px]">
          {r.groups.map((g) => {
            const nights = nightsWords(g, locale);
            return (
              <li
                key={`${g.ratePlanId}|${g.from}`}
                data-testid="change-line"
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
              >
                <span>
                  {nights}
                  {planTitle.size > 1 ? (
                    <span className="block text-xs text-muted">{planTitle.get(g.ratePlanId)}</span>
                  ) : null}
                </span>
                <span className="col-start-1 row-start-2 tabular-nums sm:col-start-auto sm:row-start-auto sm:text-end">
                  <span className="text-muted">{amount(g.before)}</span> {arrow(locale)}{" "}
                  <strong className="font-semibold">{amount(g.after)}</strong>
                  {g.minStay.was === g.minStay.now ? null : (
                    <span className="block text-xs text-muted">
                      {t("chart.minStay", g.minStay)}
                    </span>
                  )}
                </span>
                {keep ? (
                  <SubmitButton
                    size="sm"
                    variant="ghost"
                    name="nights"
                    value={`${g.ratePlanId}|${g.from}|${g.to}`}
                    aria-label={t("listing.keepMineOf", { nights })}
                    testId="keep-mine"
                    className="row-span-2 sm:row-span-1"
                  >
                    {t("listing.keepMine")}
                  </SubmitButton>
                ) : null}
              </li>
            );
          })}
        </ul>
      </details>
    </li>
  );
}

/** The rules on nights that are over: the one honest test there is before switching them on. */
async function LookBack({
  back,
  currency,
  locale,
}: {
  back: RuleSimulation | null;
  currency: string;
  locale: string;
}) {
  const t = await getTranslations("priceRules.listing");
  const amount = (minor: number) => estimate(minor, currency, locale);
  if (!back || back.soldNights === 0)
    return (
      <Card title={t("backTitle")} description={t("backLead")}>
        <p className="text-sm text-muted">{t("backNone")}</p>
      </Card>
    );
  return (
    <Card title={t("backTitle")} description={t("backLead")}>
      <dl className="flex flex-col divide-y divide-border text-sm">
        {(
          [
            [t("backSold"), t("backSoldValue", { n: back.changed, total: back.soldNights }), null],
            [
              t("backNet"),
              amount(back.raisedMinor - back.loweredMinor),
              t("backNetHint", {
                up: amount(back.raisedMinor),
                down: amount(-back.loweredMinor),
              }),
            ],
            [
              t("backEmpty"),
              t("backSoldValue", { n: back.emptyOffered, total: back.emptyNights }),
              back.emptyOffered > 0
                ? t("backEmptyHint", { pct: signedPercent(-back.emptyAverageCutBps, locale) })
                : null,
            ],
          ] as const
        ).map(([label, value, hint]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-2.5">
            <dt>
              {label}
              {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
            </dt>
            <dd className="m-0 font-semibold whitespace-nowrap tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted">{t("backNote")}</p>
    </Card>
  );
}
