import { getLocale, getTranslations } from "next-intl/server";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import type { Double } from "@/server/guests";
import { sameWords } from "../[id]/part";
import { loadDoubles } from "../guests.actions";
import { SameGuests, type Pair } from "../same";
import { asSide } from "../words";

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
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("pile.title")}
        description={t("pile.lead")}
        crumb={[{ href: "/reservations/guests", label: t("title") }, { label: t("pile.crumb") }]}
        tabs={false}
      />
      <Card>
        <SameGuests
          both
          pairs={v.can.change ? v.doubles.map((d) => pair(d, v.today, t, locale)) : []}
          words={sameWords(t)}
        />
        {v.doubles.length === 0 || !v.can.change ? (
          <EmptyState
            title={t("pile.empty")}
            description={t("pile.emptyHint")}
            action={<LinkButton href="/reservations/guests">{t("pile.back")}</LinkButton>}
          />
        ) : null}
      </Card>
    </div>
  );
}

/** Whoever stayed more often stands for both. */
function pair(
  { one, other, by }: Double,
  today: string,
  t: Awaited<ReturnType<typeof getTranslations<"guests">>>,
  locale: string,
): Pair {
  const [first, second] = other.figures.stays > one.figures.stays ? [other, one] : [one, other];
  return {
    one: asSide(first, today, t, locale),
    other: asSide(second, today, t, locale),
    by: t(`same.by.${by}`),
  };
}
