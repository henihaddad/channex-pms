"use client";

import { useOptimistic, useState } from "react";
import { useTranslations } from "next-intl";
import type { CleaningHabits } from "@pms/core";
import { Button, Card, Select } from "@/components/ui";
import type { CrewsPage } from "@/server/crews";
import { saveHabitsAction } from "./crews.actions";
import type { Change } from "@/components/use-change";

/** Every half hour is close enough to plan somebody's day with; every quarter for the short ones. */
const MINUTES = [30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 420, 480, 600, 720];
const NIGHTS = [0, 2, 3, 4, 5, 7, 10, 14, 21, 28];
type Field = keyof CleaningHabits;

/** What can be chosen, and what is said today even where it is none of these. */
const including = (choices: readonly number[], now: number | undefined): number[] =>
  [...new Set([...choices, ...(now === undefined ? [] : [now])])].sort((a, b) => a - b);

/** How long a clean takes and how often there is one during a long stay (OPS-13). */
export function Habits({ page, change }: { page: CrewsPage; change: Change }) {
  const t = useTranslations("crews.how");
  const { all, places } = page.habits;
  const may = page.can.crews;
  const [opened, setOpened] = useState<readonly string[]>([]);
  const differs = places.filter(
    (p) => Object.keys(p.own).length > 0 || opened.includes(p.propertyId),
  );
  const others = places.filter((p) => !differs.includes(p));

  const minutes = (n: number) => {
    const [h, min] = [Math.floor(n / 60), n % 60];
    return h === 0 ? t("min", { min }) : min === 0 ? t("h", { h }) : t("hMin", { h, min });
  };
  const value = (field: Field, n: number) =>
    field === "minutes" ? minutes(n) : t("nights", { n });

  const save = (
    place: { propertyId: string | null; title: string },
    was: Partial<CleaningHabits>,
    said: Partial<CleaningHabits>,
    meanwhile?: () => void,
  ) =>
    change(
      () => saveHabitsAction({ propertyId: place.propertyId, said }),
      t("saved", { place: place.title }),
      {
        back: () => saveHabitsAction({ propertyId: place.propertyId, said: was }),
        ...(meanwhile ? { meanwhile } : {}),
      },
    );
  return (
    <Card title={t("title")} description={t("lead")} data-testid="habits">
      <div className="flex flex-col">
        <Place
          title={t("everywhere")}
          said={all}
          may={may}
          value={value}
          onSay={(said, show) =>
            save({ propertyId: null, title: t("everywhere") }, all, said, show)
          }
        />
        {differs.map((p) => (
          <Place
            key={p.propertyId}
            title={p.title}
            said={p.own}
            everywhere={all}
            may={may}
            value={value}
            onSay={(said, show) => {
              // the row stays while somebody is still choosing
              setOpened((ids) => [...new Set([...ids, p.propertyId])]);
              save(p, p.own, said, show);
            }}
            onForget={() => {
              setOpened((ids) => ids.filter((id) => id !== p.propertyId));
              if (Object.keys(p.own).length > 0) save(p, p.own, {});
            }}
          />
        ))}
      </div>
      {may && places.length > 1 && others.length > 0 ? (
        <Select
          size="sm"
          value=""
          onChange={(id) => setOpened((ids) => [...ids, id])}
          aria-label={t("add")}
          testId="habits-add"
          className="mt-4 sm:w-72"
          options={[
            { value: "", label: t("add") },
            ...others.map((p) => ({ value: p.propertyId, label: p.title })),
          ]}
        />
      ) : null}
    </Card>
  );
}

function Place({
  title,
  said,
  everywhere,
  may,
  value,
  onSay,
  onForget,
}: {
  title: string;
  said: Partial<CleaningHabits>;
  /** What holds where this place says nothing of its own; left out for all places. */
  everywhere?: CleaningHabits;
  may: boolean;
  value: (field: Field, n: number) => string;
  onSay: (said: Partial<CleaningHabits>, meanwhile: () => void) => void;
  onForget?: () => void;
}) {
  const t = useTranslations("crews.how");
  const [now, show] = useOptimistic(said);
  const pick = (field: Field, choices: readonly number[]) => {
    const n = now[field];
    if (!may) return <span className="text-sm">{value(field, n ?? everywhere![field])}</span>;
    return (
      <Select
        value={n === undefined ? "" : String(n)}
        onChange={(v) => {
          const next = { ...now };
          if (v === "") delete next[field];
          else next[field] = Number(v);
          onSay(next, () => show(next));
        }}
        aria-label={t(`${field}Of`, { place: title })}
        testId={`habit-${field}`}
        options={[
          ...(everywhere
            ? [{ value: "", label: t("asElsewhere", { value: value(field, everywhere[field]) }) }]
            : []),
          ...including(choices, n).map((c) => ({ value: String(c), label: value(field, c) })),
        ]}
      />
    );
  };
  const field = "flex min-w-0 flex-col gap-1";
  return (
    <div
      role="group"
      aria-label={title}
      className="grid items-end gap-x-4 gap-y-3 border-t border-border py-4 first:border-t-0 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]"
      data-habits={title}
    >
      <div className="flex min-h-10.5 items-center justify-between gap-2 sm:justify-start">
        <bdi className="min-w-0 text-sm font-semibold wrap-anywhere">{title}</bdi>
        {onForget && may ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={onForget}
            aria-label={t("forgetOf", { place: title })}
          >
            {t("forget")}
          </Button>
        ) : null}
      </div>
      <div className={field}>
        <span className="text-xs text-muted">{t("minutes")}</span>
        {pick("minutes", MINUTES)}
      </div>
      <div className={field}>
        <span className="text-xs text-muted">{t("every")}</span>
        {pick("every", NIGHTS)}
      </div>
    </div>
  );
}
