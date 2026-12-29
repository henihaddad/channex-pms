"use client";

import { useOptimistic, useState } from "react";
import { useTranslations } from "next-intl";
import type { CleaningHabits } from "@pms/core";
import type { FollowedRegular } from "@pms/db";
import { Button, Card, Select } from "@/components/ui";
import type { CrewsPage } from "@/server/crews";
import { saveHabitsAction } from "./crews.actions";
import type { Change } from "@/components/use-change";

/** Every half hour is close enough to plan somebody's day with; every quarter for the short ones. */
const MINUTES = [30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 420, 480, 600, 720];
const NIGHTS = [0, 2, 3, 4, 5, 7, 10, 14, 21, 28];
type Field = "minutes" | "every";
type Said = Partial<CleaningHabits>;
/** What stands for nobody in the choice: nothing at all means as everywhere. */
const NOBODY = "nobody";

/** What can be chosen, and what is said today even where it is none of these. */
const including = (choices: readonly number[], now: number | undefined): number[] =>
  [...new Set([...choices, ...(now === undefined ? [] : [now])])].sort((a, b) => a - b);

/**
 * How long a clean takes, how often there is one during a long stay (OPS-13), and who cleans there
 * regularly: new cleans are theirs by themselves (CLN-2).
 */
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
  const people = page.regulars.map((p) => ({
    id: p.id,
    name: p.id === page.me ? t("you", { name: p.name }) : p.name,
  }));
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? null;

  const save = (
    place: { propertyId: string | null; title: string },
    was: Said,
    said: Said,
    meanwhile?: () => void,
  ) => {
    // nothing said means as everywhere
    const whoOf = (h: Said) => (h.who === undefined ? all.who : h.who);
    let followed: FollowedRegular = { moved: 0, stay: 0 };
    const words = () => {
      const name = nameOf(whoOf(said));
      if (whoOf(was) === whoOf(said)) return t("saved", { place: place.title });
      return [
        name === null
          ? t("nobodyNow", { place: place.title })
          : t("theirsNow", { place: place.title, name }),
        ...(followed.moved > 0
          ? [t(name === null ? "freed" : "moved", { count: followed.moved })]
          : []),
        ...(followed.stay > 0 ? [t("agreed", { count: followed.stay })] : []),
      ].join(" ");
    };
    change(
      async () => {
        followed = await saveHabitsAction({ propertyId: place.propertyId, said });
      },
      words,
      {
        back: () => saveHabitsAction({ propertyId: place.propertyId, said: was }),
        ...(meanwhile ? { meanwhile } : {}),
      },
    );
  };
  return (
    <Card
      id="habits"
      title={t("title")}
      description={t("lead")}
      className="scroll-mt-24"
      data-testid="habits"
    >
      <div className="flex flex-col">
        <Place
          title={t("everywhere")}
          said={all}
          may={may}
          value={value}
          people={people}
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
            people={people}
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
  people,
  onSay,
  onForget,
}: {
  title: string;
  said: Said;
  /** What holds where this place says nothing of its own; left out for all places. */
  everywhere?: CleaningHabits;
  may: boolean;
  value: (field: Field, n: number) => string;
  people: ReadonlyArray<{ id: string; name: string }>;
  onSay: (said: Said, meanwhile: () => void) => void;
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
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? t("nobody");
  const who = () => {
    const own = now.who;
    if (!may)
      return (
        <span className="text-sm">
          {nameOf(own === undefined ? (everywhere?.who ?? null) : own)}
        </span>
      );
    // whoever is not on the team any more cleans nowhere
    const known = people.some((p) => p.id === own) ? own! : own === undefined ? "" : NOBODY;
    return (
      <Select
        value={known}
        onChange={(v) => {
          const next: Said = { ...now, who: v === NOBODY ? null : v };
          if (v === "") delete next.who;
          onSay(next, () => show(next));
        }}
        aria-label={t("whoOf", { place: title })}
        testId="habit-who"
        options={[
          ...(everywhere
            ? [{ value: "", label: t("asElsewhere", { value: nameOf(everywhere.who) }) }]
            : []),
          { value: NOBODY, label: t("nobody") },
          ...people.map((p) => ({ value: p.id, label: p.name })),
        ]}
      />
    );
  };
  const field = "flex min-w-0 flex-col gap-1";
  return (
    <div
      role="group"
      aria-label={title}
      className="grid items-end gap-x-4 gap-y-3 border-t border-border py-4 first:border-t-0 first:pt-0 last:pb-0 sm:grid-cols-3 xl:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,1.3fr))]"
      data-habits={title}
    >
      <div className="flex items-center justify-between gap-2 sm:col-span-3 sm:justify-start xl:col-span-1 xl:min-h-10.5 xl:flex-col xl:items-start xl:justify-center xl:gap-0.5">
        <bdi className="min-w-0 text-sm font-semibold wrap-anywhere">{title}</bdi>
        {onForget && may ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={onForget}
            className="xl:-ms-3 xl:h-6"
            aria-label={t("forgetOf", { place: title })}
          >
            {t("forget")}
          </Button>
        ) : null}
      </div>
      <div className={field}>
        <span className="text-xs text-muted">{t("who")}</span>
        {who()}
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
