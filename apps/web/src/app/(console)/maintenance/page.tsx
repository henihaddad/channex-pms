import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { container } from "@/server/container";
import { guard } from "@/server/guard";
import { Repairs } from "./repairs";
import { loadRepairs } from "./repairs.actions";

export async function generateMetadata() {
  const t = await getTranslations("repairs");
  return { title: t("title") };
}

/**
 * Repairs (spec 08 §8.8): who has them, what they cost, the room they keep off sale. Persona: the
 * operations coordinator. `?issue=` opens one, which is where a notice about it leads.
 */
export default async function MaintenancePage({
  searchParams,
}: {
  searchParams: Promise<{ issue?: string }>;
}) {
  const { issue = null } = await searchParams;
  const [t, page, c] = await Promise.all([
    getTranslations("repairs"),
    guard(() => loadRepairs(issue)),
    container(),
  ]);
  const focus = page.repairs.some((r) => r.id === issue) ? issue : null;
  return (
    <ClientMessages
      namespaces={[
        "repairs",
        "photos",
        "operations.costIs",
        "operations.sending",
        "operations.severity",
        "operations.board.via",
        "operations.board.issue",
        "operations.board.nobodyYet",
        "today.you",
        "today.undo",
      ]}
    >
      <Repairs
        key={focus ?? "all"}
        page={page}
        title={t("title")}
        lead={t("lead")}
        now={c.clock.now().toString()}
        focus={focus}
      />
    </ClientMessages>
  );
}
