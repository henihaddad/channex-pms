import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { elapsed } from "@/lib/format";
import { guard } from "@/server/guard";
import { studioData, type StudioData } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";
import { NavSelect } from "../../settings/nav-select";
import { SmartPricingStudio } from "./studio";

const loadStudio = withPermission<[string], StudioData | null>(
  "yield_rule:read",
  { scope: "organization", audit: false },
  (ctx, ratePlanId) => studioData(ctx, ratePlanId),
);

export async function generateMetadata() {
  const t = await getTranslations("smartPricing");
  return { title: t("title") };
}

/**
 * One listing's smart pricing (spec 06 §6.5): the prices the rules ask for next to the ones in
 * the calendar, the sum behind each, and every rule on the same page.
 */
export default async function SmartPricingListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ ratePlanId: string }>;
  searchParams: Promise<{ night?: string }>;
}) {
  const [{ ratePlanId }, { night }, t, tc, locale, messages] = await Promise.all([
    params,
    searchParams,
    getTranslations("smartPricing"),
    getTranslations("calendar"),
    getLocale(),
    getMessages(),
  ]);
  if (!/^[0-9a-f-]{36}$/i.test(ratePlanId)) notFound();
  const data = await guard(() => loadStudio(ratePlanId));
  if (!data) notFound();
  const href = (id: string) => `/calendar/smart-pricing/${id}`;
  return (
    <div className="space-y-5">
      <PageHeader
        title={data.plan.name}
        crumb={[
          { href: "/calendar", label: tc("title") },
          { href: "/calendar/smart-pricing", label: t("title") },
          { label: data.plan.name },
        ]}
        tabs={false}
        actions={
          data.others.length > 0 ? (
            <NavSelect
              label={t("listing")}
              value={ratePlanId}
              options={[{ ratePlanId, name: data.plan.name }, ...data.others]
                .sort((a, b) => a.name.localeCompare(b.name, locale))
                .map((o) => ({
                  value: o.ratePlanId,
                  label: o.name,
                  href: href(o.ratePlanId),
                }))}
            />
          ) : null
        }
      />
      {/* the root layout sends only a few namespaces to the client; the studio needs its own */}
      <NextIntlClientProvider locale={locale} messages={{ smartPricing: messages.smartPricing }}>
        <SmartPricingStudio
          key={ratePlanId}
          data={data}
          start={night ?? null}
          lastRunText={
            data.plan.lastRunAt ? elapsed(data.plan.lastRunAt, new Date(), locale) : null
          }
        />
      </NextIntlClientProvider>
    </div>
  );
}
