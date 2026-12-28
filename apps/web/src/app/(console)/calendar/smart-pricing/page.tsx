import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { May } from "@/components/doors";
import { Card, EmptyState, LinkButton, PageHeader, Stat, SubmitButton } from "@/components/ui";
import { guard } from "@/server/guard";
import { smartPricingOverview } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";
import { ListingsTable } from "./listings-table";
import { setUpSmartPricingAction } from "./smart-pricing.actions";

const loadOverview = withPermission(
  "yield_rule:read",
  { scope: "organization", audit: false },
  (ctx) => smartPricingOverview(ctx),
);

export async function generateMetadata() {
  const t = await getTranslations("smartPricing");
  return { title: t("title") };
}

/** Every listing's smart pricing at a glance (spec 06 §6.5), and one button to start them all. */
export default async function SmartPricingPage() {
  const [listings, t, locale, messages] = await Promise.all([
    guard(() => loadOverview()),
    getTranslations("smartPricing"),
    getLocale(),
    getMessages(),
  ]);
  const count = (n: number) => new Intl.NumberFormat(locale === "en" ? "en-GB" : locale).format(n);
  const fresh = listings.filter((l) => !l.configured);
  const automatic = listings.filter((l) => l.settings.mode === "automatic");
  const suggesting = listings.filter((l) => l.settings.mode === "suggest");
  const waiting = suggesting.reduce((n, l) => n + (l.lastRun?.changed ?? 0), 0);
  const kept = listings.reduce((n, l) => n + (l.lastRun?.kept ?? 0), 0);

  if (listings.length === 0)
    return (
      <div className="space-y-5">
        <PageHeader title={t("title")} description={t("lead")} />
        <Card>
          <EmptyState
            title={t("overview.emptyTitle")}
            description={t("overview.emptyBody")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("overview.addProperty")}
              </LinkButton>
            }
          />
        </Card>
      </div>
    );

  const setUp = (
    <May do="yield_rule:update">
      {" "}
      <form action={setUpSmartPricingAction}>
        <SubmitButton testId="set-up-smart-pricing" pendingLabel={t("overview.settingUp")}>
          {t("overview.setUp", { n: fresh.length })}
        </SubmitButton>
      </form>
    </May>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={fresh.length > 0 && fresh.length < listings.length ? setUp : null}
      />
      {fresh.length === listings.length ? (
        <Card>
          <div className="grid items-center gap-6 py-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div>
              <h2 className="font-display text-2xl font-bold">{t("overview.startTitle")}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">{t("overview.startBody")}</p>
              <div className="mt-5">{setUp}</div>
            </div>
            <ol className="flex flex-col gap-3 text-sm">
              {(["learn", "review", "relax"] as const).map((step, i) => (
                <li key={step} className="flex gap-3 rounded-control bg-surface-secondary p-3.5">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-xs font-bold text-accent-foreground">
                    {i + 1}
                  </span>
                  <span>
                    <span className="font-semibold">{t(`overview.steps.${step}`)}</span>
                    <span className="block text-muted">{t(`overview.steps.${step}Hint`)}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={t("overview.automatic")} value={count(automatic.length)} />
          <Stat label={t("overview.suggesting")} value={count(suggesting.length)} />
          <Stat
            label={t("overview.waiting")}
            value={count(waiting)}
            hint={waiting > 0 ? t("overview.waitingHint") : undefined}
            testId="nights-waiting"
          />
          <Stat
            label={t("overview.kept")}
            value={count(kept)}
            hint={kept > 0 ? t("overview.keptHint") : undefined}
          />
        </div>
      )}
      {/* the root layout sends only a few namespaces to the client; this table needs its own */}
      <NextIntlClientProvider locale={locale} messages={{ smartPricing: messages.smartPricing }}>
        <ListingsTable
          listings={listings.map((l) => ({
            ratePlanId: l.ratePlanId,
            name: l.name,
            city: l.city,
            currency: l.currency,
            configured: l.configured,
            settings: l.settings,
            lastRun: l.lastRun,
          }))}
        />
      </NextIntlClientProvider>
      <p className="max-w-prose text-xs text-muted">{t("basis.market")}</p>
    </div>
  );
}
