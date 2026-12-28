import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { RulesPageBody } from "@/components/rules/overview";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadRulesAction } from "./rules.actions";

export async function generateMetadata() {
  const t = await getTranslations("rulesPage");
  return { title: t("title") };
}

/** How late and how far ahead guests can book, place by place (spec 06 §6.4). */
export default async function RulesPage({
  searchParams,
}: {
  searchParams: Promise<{ propertyId?: string }>;
}) {
  const [{ propertyId }, t, tc, overview] = await Promise.all([
    searchParams,
    getTranslations("rulesPage"),
    getTranslations("perPlace"),
    guard(() => loadRulesAction()),
  ]);
  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} description={t("lead")} />
      {overview.places.length === 0 ? (
        <Card>
          <EmptyState
            title={tc("emptyTitle")}
            description={t("emptyBody")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {tc("addPlace")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <ClientMessages namespaces={["rulesPage", "perPlace", "calendar.weekdayShort"]}>
          <RulesPageBody overview={overview} {...(propertyId ? { open: propertyId } : {})} />
        </ClientMessages>
      )}
    </div>
  );
}
