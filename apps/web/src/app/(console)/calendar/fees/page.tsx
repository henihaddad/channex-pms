import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { FeesPageBody } from "@/components/fees/overview";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadFeesOverview } from "./fees.actions";

export async function generateMetadata() {
  const t = await getTranslations("feesPage");
  return { title: t("title") };
}

/** Fees, discounts and taxes of direct stays, place by place (spec 10 §10.2b). */
export default async function FeesPage({
  searchParams,
}: {
  searchParams: Promise<{ propertyId?: string }>;
}) {
  const [{ propertyId }, t, tp, overview] = await Promise.all([
    searchParams,
    getTranslations("feesPage"),
    getTranslations("perPlace"),
    guard(() => loadFeesOverview()),
  ]);
  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} description={t("lead")} />
      {overview.places.length === 0 ? (
        <Card>
          <EmptyState
            title={tp("emptyTitle")}
            description={t("emptyBody")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {tp("addPlace")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <ClientMessages namespaces={["feesPage", "perPlace", "fees", "stayPrice"]}>
          <FeesPageBody overview={overview} {...(propertyId ? { open: propertyId } : {})} />
        </ClientMessages>
      )}
    </div>
  );
}
