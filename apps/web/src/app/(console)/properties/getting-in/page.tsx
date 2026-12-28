import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { GettingIn } from "@/components/way-in/getting-in";
import { guard } from "@/server/guard";
import { loadGettingIn } from "./getting-in.actions";

export async function generateMetadata() {
  const t = await getTranslations("wayIn");
  return { title: t("title") };
}

/** How guests get into every place, and what the doors have to learn (spec 08 §8.4a). */
export default async function GettingInPage({
  searchParams,
}: {
  searchParams: Promise<{ propertyId?: string }>;
}) {
  const [{ propertyId }, t, tp, page] = await Promise.all([
    searchParams,
    getTranslations("wayIn"),
    getTranslations("perPlace"),
    guard(() => loadGettingIn()),
  ]);
  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} description={t("lead")} />
      {page.places.length === 0 ? (
        <Card>
          <EmptyState
            title={tp("emptyTitle")}
            description={t("lead")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {tp("addPlace")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <ClientMessages namespaces={["wayIn", "doors", "perPlace"]}>
          <GettingIn page={page} {...(propertyId ? { open: propertyId } : {})} />
        </ClientMessages>
      )}
    </div>
  );
}
