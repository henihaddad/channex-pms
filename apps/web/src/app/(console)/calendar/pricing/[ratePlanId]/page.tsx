import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { PricingStudio } from "@/components/smart-pricing/studio";
import { LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadPricingDetail } from "../pricing.actions";

export async function generateMetadata() {
  const t = await getTranslations("smartPricing");
  return { title: t("title") };
}

/** Smart pricing for one place: the months ahead, the reason behind every price, the controls. */
export default async function PlacePricingPage({
  params,
}: {
  params: Promise<{ ratePlanId: string }>;
}) {
  const { ratePlanId } = await params;
  const [t, tn, detail] = await Promise.all([
    getTranslations("smartPricing"),
    getTranslations("nav"),
    guard(() => loadPricingDetail(ratePlanId)),
  ]);
  return (
    <div className="space-y-5">
      <PageHeader
        title={detail.place.name}
        crumb={[
          { href: "/calendar", label: tn("calendar") },
          { href: "/calendar/pricing", label: t("title") },
          { label: detail.place.name },
        ]}
        actions={
          <LinkButton href={`/calendar?propertyId=${detail.place.propertyId}`} variant="secondary">
            {tn("calendar")}
          </LinkButton>
        }
      />
      <ClientMessages namespaces={["smartPricing", "holidays"]}>
        <PricingStudio detail={detail} />
      </ClientMessages>
    </div>
  );
}
