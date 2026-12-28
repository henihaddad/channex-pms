import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { myRights } from "@/server/my-rights";
import { loadAmenities } from "../properties.actions";
import { Offers } from "./offers";

export async function generateMetadata() {
  const t = await getTranslations("properties.tabs");
  return { title: t("amenities") };
}

/**
 * What each property offers (spec 03 §3.2a, tab "Amenities"): an Airbnb import fills it in, and it
 * is ticked here from one list. The booking site shows it in the guest's language and lets guests
 * filter by it. Persona: the property manager.
 */
export default async function AmenitiesPage() {
  const t = await getTranslations("properties");
  const [places, rights] = await Promise.all([guard(() => loadAmenities()), myRights()]);
  return (
    <div className="space-y-5">
      <PageHeader title={t("title")} titleOnPhone={false} description={t("tabs.amenitiesLead")} />
      {places.length === 0 ? (
        <Card>
          <EmptyState title={t("emptyTitle")} description={t("empty")} />
        </Card>
      ) : (
        <ClientMessages namespaces={["offers", "amenities", "perPlace"]}>
          <Offers places={places} mayChange={rights.may("property:update")} />
        </ClientMessages>
      )}
    </div>
  );
}
