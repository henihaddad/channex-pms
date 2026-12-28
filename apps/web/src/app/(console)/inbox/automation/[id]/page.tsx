import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Id } from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { guard } from "@/server/guard";
import { loadMessage } from "../automation.actions";
import { MessageEditor } from "../editor";

export async function generateMetadata() {
  const t = await getTranslations("automatic");
  return { title: t("title") };
}

/** One automatic message to read, change, switch on or off. */
export default async function MessagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Id.is(id)) notFound();
  const page = await guard(() => loadMessage({ id }));
  return (
    <ClientMessages namespaces={["automatic", "perPlace"]}>
      <MessageEditor page={page} />
    </ClientMessages>
  );
}
