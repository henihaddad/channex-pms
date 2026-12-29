import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { CrewsAndChecklists } from "./crews-page";
import { loadCrewsPage } from "./crews.actions";

export async function generateMetadata() {
  const t = await getTranslations("operations");
  return { title: t("crewsTitle") };
}

/** Crews & checklists (spec 08 §8.6, §8.7). Persona: the operations coordinator. */
export default async function CrewsPage() {
  const t = await getTranslations("operations");
  const { links, ...page } = await guard(() => loadCrewsPage());
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("crewsTitle")} description={t("crewsLead")} />
      <ClientMessages namespaces={["crews", "perPlace", "byLink", "members.left"]}>
        <CrewsAndChecklists page={page} links={links} />
      </ClientMessages>
    </div>
  );
}
