import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { guard } from "@/server/guard";
import { loadRooms } from "./blocks.actions";
import { Rooms } from "./rooms";

export async function generateMetadata() {
  const t = await getTranslations("operations");
  return { title: t("blocksTitle") };
}

/**
 * Nights kept off sale, owner stays among them, and the state of every room (spec 08 §8.11): out of
 * order takes a room off sale, out of service does not. Persona: the operations coordinator.
 */
export default async function BlocksPage() {
  const { rooms, blocks } = await guard(() => loadRooms());
  return (
    <ClientMessages
      namespaces={[
        "rooms",
        "perPlace",
        "stays.block",
        "operations.blocksTitle",
        "operations.blockReason",
        "operations.unitState",
      ]}
    >
      <Rooms rooms={rooms} blocks={blocks} />
    </ClientMessages>
  );
}
