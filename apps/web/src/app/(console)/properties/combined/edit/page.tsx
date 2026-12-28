import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadCombineForm, previewCombineAction } from "../combined.actions";
import { CombineForm, TakeApart, type CombineLabels, type PlaceOption } from "../combine-form";
import { nameOf } from "../words";

type Search = Promise<{ whole?: string; part?: string | string[] }>;

export async function generateMetadata() {
  const t = await getTranslations("properties.combined");
  return { title: t("form.new") };
}

/**
 * Say which listings are the same rooms, or change it (spec 06 §6.2a). `whole` and `part` fill the
 * form in, from a card, a property or two listings at one address.
 */
export default async function CombinePage({ searchParams }: { searchParams: Search }) {
  const [sp, t, tp, locale] = await Promise.all([
    searchParams,
    getTranslations("properties.combined"),
    getTranslations("properties"),
    getLocale(),
  ]);
  const { places, parts } = await guard(() => loadCombineForm());
  const mine = new Set(places.map((p) => p.id));
  const whole = places.find((p) => p.id === sp.whole);
  const now = parts.filter((p) => p.wholeId === whole?.id && mine.has(p.partId));
  const linked = now.length > 0;
  const wanted = [sp.part ?? []].flat().filter((id) => mine.has(id) && id !== whole?.id);
  const units = Object.fromEntries([
    ...wanted.map((id) => [id, 1] as const),
    ...now.map((p) => [p.partId, p.units] as const),
  ]);
  const input = {
    wholeId: whole?.id ?? "",
    parts: Object.entries(units).map(([partId, n]) => ({ partId, units: n })),
  };
  const words =
    whole && input.parts.length > 0
      ? await guard(() => previewCombineAction({ propertyId: whole.propertyId, ...input }))
      : null;
  const wholes = new Set(parts.map((p) => p.wholeId));
  const place = whole ? nameOf(whole) : "";
  const labels: CombineLabels = {
    whole: t("form.whole"),
    wholeHint: t("form.wholeHint"),
    choose: t("form.choose"),
    parts: t("form.parts"),
    partsHint: t("form.partsHint"),
    search: t("form.search"),
    nothing: t("form.nothing", { query: "{query}" }),
    sameAddress: t("form.sameAddress"),
    sameProperty: t("form.sameProperty"),
    isWhole: t("form.isWhole"),
    effects: t("form.effects"),
    pick: t("form.pick"),
    counting: t("form.counting"),
    save: linked ? t("form.saveChange") : t("form.save"),
    saving: t("form.saving"),
    cancel: t("form.cancel"),
    apart: t("form.apart"),
    apartTitle: t("form.apartTitle", { place }),
    apartBody: t("form.apartBody"),
    apartGo: t("form.apartGo"),
  };
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={linked ? t("form.edit", { place }) : t("form.new")}
        tabs={false}
        crumb={[
          { href: "/properties", label: tp("title") },
          { href: "/properties/combined", label: t("title") },
          { label: linked ? place : t("form.new") },
        ]}
        actions={
          linked && whole ? (
            <TakeApart wholeId={whole.id} propertyId={whole.propertyId} labels={labels} />
          ) : null
        }
      />
      <CombineForm
        key={input.wholeId}
        places={places
          .map((p): PlaceOption => ({
            id: p.id,
            propertyId: p.propertyId,
            name: nameOf(p),
            facts: [p.city, t("card.sleeps", { n: p.sleeps })].filter(Boolean).join(" · "),
            count: p.count,
            address: p.address,
            unitsLabel: t("form.units", { place: nameOf(p) }),
            ofCount: t("form.ofCount", { count: p.count }),
            isWhole: wholes.has(p.id) && p.id !== whole?.id,
          }))
          // what is in it already on top, and it stays there while somebody ticks
          .sort(
            (a, b) =>
              Number(b.id in units) - Number(a.id in units) || a.name.localeCompare(b.name, locale),
          )}
        first={{ wholeId: input.wholeId, units, words }}
        linked={linked}
        labels={labels}
      />
    </div>
  );
}
