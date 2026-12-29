import { getLocale, getTranslations } from "next-intl/server";
import { Changes } from "@/components/changes";
import { ClientMessages } from "@/components/client-messages";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import type { Double } from "@/server/guests";
import { loadDoubles } from "../guests.actions";
import { SameGuests, type Pair } from "../same";
import { asSide, type T } from "../words";

export async function generateMetadata() {
  const t = await getTranslations("guests");
  return { title: t("pile.title") };
}

/**
 * Guests who may be one person (spec 08 GST-2; persona: `property_manager`, `reservations_agent`):
 * nothing sure enough to join them by itself, so somebody who knows them says so, pair by pair.
 */
export default async function DoublesPage() {
  const [t, locale, v] = await Promise.all([
    getTranslations("guests"),
    getLocale(),
    guard(() => loadDoubles()),
  ]);
  return (
    <ClientMessages namespaces={["guests", "perPlace"]}>
      <Changes>
        <div className="flex flex-col gap-5">
          <PageHeader
            title={t("pile.title")}
            description={t("pile.lead")}
            crumb={[
              { href: "/reservations/guests", label: t("title") },
              { label: t("pile.crumb") },
            ]}
            tabs={false}
          />
          <SameGuests
            both
            pairs={v.can.change ? v.doubles.map((d) => pair(d, v.today, t, locale)) : []}
            empty={
              <Card>
                <EmptyState
                  title={t("pile.empty")}
                  description={t("pile.emptyHint")}
                  action={<LinkButton href="/reservations/guests">{t("pile.back")}</LinkButton>}
                />
              </Card>
            }
          />
        </div>
      </Changes>
    </ClientMessages>
  );
}

/** Whoever stayed more often stands for both. */
function pair({ one, other, by }: Double, today: string, t: T, locale: string): Pair {
  const [first, second] = other.figures.stays > one.figures.stays ? [other, one] : [one, other];
  return {
    one: asSide(first, today, t, locale),
    other: asSide(second, today, t, locale),
    by: t(`same.by.${by}`),
  };
}
