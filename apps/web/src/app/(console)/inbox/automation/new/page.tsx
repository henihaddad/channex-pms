import { getTranslations } from "next-intl/server";
import { Id, readyMade } from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { guard } from "@/server/guard";
import { loadMessage } from "../automation.actions";
import { MessageEditor } from "../editor";

export async function generateMetadata() {
  const t = await getTranslations("automatic.editor");
  return { title: t("new") };
}

/** A new automatic message: empty, from a ready-made one, or a copy of another. */
export default async function NewMessagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { copy, kind } = await searchParams;
  const from =
    copy && Id.is(copy) ? { copyOf: copy } : { kind: kind && readyMade(kind) ? kind : null };
  const page = await guard(() => loadMessage(from));
  return (
    <ClientMessages namespaces={["automatic", "perPlace"]}>
      <MessageEditor page={page} />
    </ClientMessages>
  );
}
