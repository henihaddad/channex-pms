import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { Card, SectionTitle } from "@/components/ui";
import { dateThere, dayMonth, elapsed } from "@/lib/format";
import { guard } from "@/server/guard";
import { dayHere } from "@/server/portfolio-day";
import { loadAssistantAction } from "./assistant.actions";
import { AssistantSettings } from "./assistant-settings";

export async function generateMetadata() {
  const t = await getTranslations("assistant");
  return { title: t("title") };
}

/**
 * Settings → AI writing (spec 09 §9.3a). Persona: the `org_owner` or `org_admin` who decides whether
 * guests' words may go to a model, and pays for it. The page says what leaves, what never does and
 * who agreed to it, before and after the connection is made.
 */
export default async function AssistantSettingsPage() {
  const t = await getTranslations("assistant");
  const locale = await getLocale();
  const [{ connection, shared, mayChange }, { zone }] = await Promise.all([
    guard(() => loadAssistantAction()),
    dayHere(),
  ]);
  const now = new Date();
  return (
    <ClientMessages namespaces={["assistant"]}>
      <div className="flex flex-col gap-6">
        <SectionTitle>{t("title")}</SectionTitle>
        {connection ? null : (
          <Card>
            <div className="flex flex-col gap-2 text-sm">
              <p>{t("intro")}</p>
              <p className="text-muted">{t("without")}</p>
            </div>
          </Card>
        )}
        <AssistantSettings
          connection={connection}
          shared={shared}
          mayChange={mayChange}
          connectedOn={
            connection
              ? {
                  day: dayMonth(dateThere(connection.acceptedAt, zone), locale),
                  used: connection.lastOkAt ? elapsed(connection.lastOkAt, now, locale) : null,
                  failed: connection.lastErrorAt
                    ? elapsed(connection.lastErrorAt, now, locale)
                    : null,
                }
              : null
          }
        />
      </div>
    </ClientMessages>
  );
}
