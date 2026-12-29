"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Checkbox, Choices, Input } from "@/components/ui";
import { commas } from "@/lib/format";
import type { CrewsPage } from "@/server/crews";
import type { Regularly } from "./regular";

/** Which cleans are somebody's by themselves: none, all of them, or those at some places. */
export interface Which {
  kind: "none" | "all" | "some";
  places: readonly string[];
}
/** From so many places on, one is found by writing a part of its name. */
const FIND_FROM = 9;

export const whichOf = (r: Regularly): Which => ({
  kind: r.all ? "all" : r.places.length > 0 ? "some" : "none",
  places: r.places.map((p) => p.id),
});
/** What is sent: some places without one of them chosen are none. */
export const placesOf = (w: Which): "all" | string[] =>
  w.kind === "all" ? "all" : w.kind === "some" ? [...w.places] : [];

/** Whoever cleans somewhere regularly gets the new cleans there without anybody giving them out (CLN-2). */
export function WhichCleans({
  page,
  who,
  value,
  onChange,
}: {
  page: CrewsPage;
  /** Whom it is about, once they are on the team. */
  who: string | undefined;
  value: Which;
  onChange: (value: Which) => void;
}) {
  const t = useTranslations("byLink.which");
  const locale = useLocale();
  const [part, setPart] = useState("");
  const { all, places } = page.habits;
  const nameOf = new Map(page.regulars.map((p) => [p.id, p.name]));
  /** Who cleans there regularly now, when it is somebody else. */
  const other = (own: { who?: string | null }): string | null => {
    const id = own.who === undefined ? all.who : own.who;
    return id === null || id === who ? null : (nameOf.get(id) ?? null);
  };
  const others = [...new Set(places.flatMap((p) => other(p.own) ?? []))];
  const found = places.filter((p) => p.title.toLowerCase().includes(part.trim().toLowerCase()));
  const pick = (id: string, on: boolean) =>
    onChange({
      ...value,
      places: on ? [...value.places, id] : value.places.filter((x) => x !== id),
    });
  return (
    <div className="flex flex-col gap-3">
      <Choices
        label={t("title")}
        value={value.kind}
        onChange={(kind) => onChange({ ...value, kind })}
        testId="which-cleans"
        options={[
          { value: "none", label: t("none"), hint: t("noneHint") },
          {
            value: "all",
            label: t("all"),
            hint:
              others.length > 0 ? t("instead", { names: commas(others, locale) }) : t("allHint"),
          },
          ...(places.length > 1 ? [{ value: "some" as const, label: t("some") }] : []),
        ]}
      />
      {value.kind === "some" ? (
        <div className="flex flex-col gap-2">
          {places.length >= FIND_FROM ? (
            <Input
              type="search"
              value={part}
              onChange={(e) => setPart(e.target.value)}
              placeholder={t("find")}
              aria-label={t("find")}
              dir="auto"
            />
          ) : null}
          <ul
            className="-mx-1 max-h-64 overflow-y-auto overscroll-contain px-1"
            data-testid="which-places"
          >
            {found.map((p) => {
              const now = other(p.own);
              return (
                <li key={p.propertyId} className="flex items-center justify-between gap-3 py-1.5">
                  <Checkbox
                    checked={value.places.includes(p.propertyId)}
                    onChange={(on) => pick(p.propertyId, on)}
                  >
                    <bdi>{p.title}</bdi>
                  </Checkbox>
                  {now ? (
                    <span className="shrink-0 text-xs text-muted">{t("now", { name: now })}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
