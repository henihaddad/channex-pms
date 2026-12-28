import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { PricingOverview } from "@/components/smart-pricing/overview";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadPricingOverview } from "./pricing.actions";

export async function generateMetadata() {
  const t = await getTranslations("smartPricing");
  return { title: t("title") };
}

/** Smart pricing across the portfolio (spec 06 §6.5c): what waits, what it earned, place by place. */
export default async function SmartPricingPage({
  searchParams,
}: {
  searchParams: Promise<{ propertyId?: string }>;
}) {
  const [{ propertyId }, t, places] = await Promise.all([
    searchParams,
    getTranslations("smartPricing"),
    guard(() => loadPricingOverview()),
  ]);
  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} description={t("lead")} />
      {places.length === 0 ? (
        <Card>
          <EmptyState
            title={t("emptyTitle")}
            description={t("emptyBody")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("addPlace")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <ClientMessages namespaces={["smartPricing"]}>
          <PricingOverview places={places} {...(propertyId ? { highlight: propertyId } : {})} />
        </ClientMessages>
      )}
    </div>
  );
}
