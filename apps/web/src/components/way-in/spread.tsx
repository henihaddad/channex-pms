"use client";

import { useTranslations } from "next-intl";
import { SpreadDialog } from "@/components/spread-dialog";
import type { PlaceWays, WaysChange } from "@/server/getting-in";
import { saidThere, type SpreadPart } from "./draft";

/** How guests get in, for other places in one save. Codes are never copied. */
export function SpreadWays({
  place,
  others,
  said,
  onSave,
  ...dialog
}: {
  open: boolean;
  onClose: () => void;
  place: PlaceWays;
  others: readonly PlaceWays[];
  said: WaysChange;
  withThis: boolean;
  busy: boolean;
  failed: boolean;
  onSave: (changes: WaysChange[]) => void;
}) {
  const t = useTranslations("wayIn");
  const { own } = said;
  if (!own) return null;
  // "somebody lets them in" says nothing without who and where
  const met = own.way === "met";
  const parts: SpreadPart[] = [
    "way",
    ...(met ? [] : (["notes"] as const)),
    ...(own.staffNote ? (["staff"] as const) : []),
  ];
  const real = (ticked: ReadonlySet<SpreadPart>): ReadonlySet<SpreadPart> =>
    met && ticked.has("way") ? new Set<SpreadPart>([...ticked, "notes"]) : ticked;
  return (
    <SpreadDialog
      {...dialog}
      from={place.title}
      others={others.map((p) => ({ propertyId: p.id, name: p.title, city: p.city, place: p }))}
      parts={parts.map((key) => ({ key, label: t(`part.${key === "way" && met ? "both" : key}`) }))}
      ticked={["way"]}
      has={({ place: p }, ticked) =>
        [
          ...(ticked.has("way") && p.own ? [t(`ways.${p.own.way}`)] : []),
          ...(real(ticked).has("notes") && p.own ? firstOf(p.own.notes, p.own.mainLocale) : []),
          ...(ticked.has("staff") && p.own?.staffNote ? [t("staffHas")] : []),
        ].join(" · ")
      }
      {...(others.some((p) => p.own?.way === "fixed") ? { note: t("spreadNote") } : {})}
      onSave={(places, ticked) =>
        onSave(places.map(({ place: p }) => saidThere(own, p, real(ticked))))
      }
    />
  );
}

const firstOf = (notes: Record<string, string>, main: string): string[] => {
  const text = notes[main] ?? Object.values(notes)[0];
  return text ? [`“${text.split("\n")[0]!}”`] : [];
};
