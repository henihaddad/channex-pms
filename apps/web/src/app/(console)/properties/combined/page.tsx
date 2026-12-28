import { getLocale, getTranslations } from "next-intl/server";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import type { CombinedListing } from "@/server/combined-listings";
import { guard } from "@/server/guard";
import { loadCombinedListings } from "./combined.actions";
import { HousePlan } from "./house-plan";

export async function generateMetadata() {
  const t = await getTranslations("combined");
  return { title: t("title") };
}

/**
 * Combined listings (spec 06 §6.7b; persona: the owner of a house that is sold whole and by the
 * floor): what is made of what, drawn as the house it is.
 */
export default async function CombinedListingsPage() {
  const [view, t] = await Promise.all([
    guard(() => loadCombinedListings()),
    getTranslations("combined"),
  ]);
  const add = (
    <LinkButton href="/properties/combined/new" variant="primary" data-testid="add-combined">
      {t("add")}
    </LinkButton>
  );
  return (
    <div className="flex flex-col gap-5" data-testid="combined-listings">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={view.combined.length > 0 ? add : null}
      />
      {view.combined.length === 0 ? (
        <Card>
          <EmptyState
            title={t("none.title")}
            description={<span className="block max-w-[640px]">{t("none.body")}</span>}
            action={add}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
          {view.combined.map((c) => (
            <House key={c.whole.id} c={c} />
          ))}
        </div>
      )}
    </div>
  );
}

async function House({ c }: { c: CombinedListing }) {
  const [t, locale] = await Promise.all([getTranslations("combined"), getLocale()]);
  const parts = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    c.parts.map((p) => p.title),
  );
  return (
    <Card className="flex flex-col gap-4" data-testid="combined-listing">
      <HousePlan
        whole={{ title: c.whole.title, line: t("sleeps", { n: c.whole.sleeps }) }}
        parts={c.parts.map((p) => ({
          id: p.id,
          title: p.title,
          weight: p.sleeps * p.needs,
          line:
            p.rooms > 1 ? t("takes", { n: p.needs, rooms: p.rooms }) : t("sleeps", { n: p.sleeps }),
        }))}
      />
      <div className="flex items-end justify-between gap-4">
        <p className="text-sm text-muted">
          {c.parts.length === 1 ? t("ruleOne") : t("rule", { whole: c.whole.title, parts })}
        </p>
        <LinkButton size="sm" href={`/properties/combined/${c.whole.id}`}>
          {t("change")}
        </LinkButton>
      </div>
    </Card>
  );
}
