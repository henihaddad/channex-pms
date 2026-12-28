import { getTranslations } from "next-intl/server";
import { Id } from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { guard } from "@/server/guard";
import { loadAutomatic } from "./automation.actions";
import { MessagesPage } from "./messages-page";

export async function generateMetadata() {
  const t = await getTranslations("automatic");
  return { title: t("title") };
}

const idOf = (v: string | undefined): string | null => (v && Id.is(v) ? v : null);

/**
 * Automatic messages (spec 09 §9.5): what every guest gets by itself, along the stay, beside the
 * whole of it as one of them reads it. Personas: the property manager and guest relations.
 */
export default async function AutomaticMessagesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const page = await guard(() =>
    loadAutomatic({ guest: idOf(sp["guest"]), place: idOf(sp["place"]) }),
  );
  return (
    <ClientMessages namespaces={["automatic", "replies", "perPlace"]}>
      <MessagesPage page={page} added={idOf(sp["added"])} />
    </ClientMessages>
  );
}
