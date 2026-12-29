import { getTranslations } from "next-intl/server";
import { channelKey } from "@pms/core";
import { ADAPTERS } from "@/api/adapters";
import { ClientMessages } from "@/components/client-messages";
import { Card, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { listProperties } from "../../properties/properties.actions";
import { loadHealthBoard } from "../channels.actions";
import { ConnectionWizard, type VisibleStep, type WizardLabels } from "./wizard";

export async function generateMetadata() {
  const t = await getTranslations("channels");
  return { title: t("connect") };
}

const STEPS: VisibleStep[] = ["channel", "settings", "test", "match", "golive", "done"];
/** Messages the wizard fills on the client (`{channel}` and the like), read without formatting. */
const RAW = [
  "testFailed",
  "testFailedNoMessage",
  "likelyCause",
  "created",
  "live",
  "notReady",
  "notReadyNoReason",
] as const;
const PLAIN = [
  "stepsLabel",
  "channel",
  "property",
  "account",
  "none",
  "next",
  "nextPending",
  "back",
  "airbnbBody",
  "airbnbButton",
  "unknownType",
  "test",
  "testing",
  "testOk",
  "load",
  "loading",
  "create",
  "creating",
  "saveRooms",
  "saving",
  "activate",
  "activating",
  "goChannels",
  "fixRooms",
  "failed",
] as const;

export default async function NewChannelPage({
  searchParams,
}: {
  /** A link from another page can have both chosen already; the channel by its key: `booking_com`. */
  searchParams: Promise<{ propertyId?: string; channel?: string }>;
}) {
  const { propertyId, channel } = await searchParams;
  const t = await getTranslations("channels");
  const tw = await getTranslations("channels.wizard");
  const [properties, board] = await guard(() => Promise.all([listProperties(), loadHealthBoard()]));
  const labels = {
    ...Object.fromEntries(PLAIN.map((k) => [k, tw(k)])),
    ...Object.fromEntries(RAW.map((k) => [k, tw.raw(k) as string])),
    steps: Object.fromEntries(STEPS.map((k) => [k, tw(`steps.${k}`)])),
  } as WizardLabels;
  return (
    <div className="space-y-6">
      <PageHeader title={t("connect")} />
      <Card>
        <ClientMessages namespaces={["channels.mapping"]}>
          <ConnectionWizard
            properties={properties.map((p) => ({ id: p.id, title: p.title }))}
            accounts={board.accounts.map((a) => ({
              id: a.id,
              label: a.label,
              adapterCode: a.adapterCode,
            }))}
            initialPropertyId={propertyId}
            initialChannel={ADAPTERS.find((a) => channelKey(a) === channel)}
            labels={labels}
          />
        </ClientMessages>
      </Card>
    </div>
  );
}
