"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { BookingRules } from "@pms/core";
import { saveRulesAction } from "@/app/(console)/calendar/rules/rules.actions";
import { ListingThumb } from "@/components/listing-thumb";
import { Input, useToast } from "@/components/ui";
import { dayMonth, dayMonthYear } from "@/lib/format";
import { RulesEditor } from "./editor";
import type { RulePlace, RulesAnswer, RulesChange, RulesOverview } from "./types";
import { ruleList } from "./words";

/** Every place with how guests can book it, and the nights that leaves open today. */
export function RulesPageBody({
  overview: { places, can },
  open: first,
}: {
  overview: RulesOverview;
  /** The place a link from its calendar or its settings opens at once. */
  open?: string;
}) {
  const tc = useTranslations("perPlace");
  const locale = useLocale();
  const router = useRouter();
  const [toast, show] = useToast();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<{ id: string; unsaved: BookingRules | null } | null>(
    first && places.some((p) => p.propertyId === first) ? { id: first, unsaved: null } : null,
  );
  const editing = open && places.find((p) => p.propertyId === open.id);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return places
      .filter((p) => !needle || `${p.name} ${p.city ?? ""}`.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
  }, [places, q, locale]);

  const undo = async (before: RulesChange[]) => {
    const r = await saveRulesAction(before).catch((): RulesAnswer => ({ ok: false }));
    show({ text: r.ok ? tc("undone") : tc("failed"), ...(r.ok ? {} : { error: true }) });
    router.refresh();
  };
  const saved = (place: RulePlace, r: Extract<RulesAnswer, { ok: true }>) => {
    setOpen(null);
    show({
      text:
        r.places === 1
          ? tc("saved", {
              // "use for other places" can be one other place: name the one that was changed
              place:
                places.find((p) => p.propertyId === r.before[0]?.propertyId)?.name ?? place.name,
            })
          : tc("savedMany", { count: r.places }),
      action: { label: tc("undo"), run: () => undo(r.before) },
    });
    router.refresh();
  };

  return (
    <>
      {toast}
      {places.length > 5 ? (
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tc("search")}
          aria-label={tc("search")}
          className="sm:max-w-64"
        />
      ) : null}
      <ul
        className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface"
        data-testid="rule-places"
      >
        {shown.map((p) => (
          <PlaceRow
            key={p.propertyId}
            place={p}
            onOpen={() => setOpen({ id: p.propertyId, unsaved: null })}
          />
        ))}
        {shown.length === 0 ? (
          <li className="px-5 py-8 text-center text-sm text-muted">{tc("noMatch")}</li>
        ) : null}
      </ul>
      {editing ? (
        <RulesEditor
          key={editing.propertyId}
          place={editing}
          places={places}
          can={can}
          start={open.unsaved}
          onClose={(unsaved) => {
            setOpen(null);
            if (unsaved)
              show({
                text: tc("notSaved", { place: editing.name }),
                action: {
                  label: tc("reopen"),
                  run: () => {
                    show(null);
                    setOpen({ id: editing.propertyId, unsaved });
                  },
                },
              });
          }}
          onSaved={(r) => saved(editing, r)}
        />
      ) : null}
    </>
  );
}

function PlaceRow({ place: p, onOpen }: { place: RulePlace; onOpen: () => void }) {
  const t = useTranslations("rulesPage");
  const locale = useLocale();
  const words = ruleList(p.rules, (k, v) => t(k, v));
  const date = (iso: string) =>
    (iso.slice(0, 4) === p.today.slice(0, 4) ? dayMonth : dayMonthYear)(iso, locale);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3.5 gap-y-2 px-4 py-4 text-start hover:bg-background focus-visible:-outline-offset-2 sm:px-5 lg:grid-cols-[auto_minmax(0,15rem)_minmax(0,1fr)_minmax(0,14rem)]"
        data-testid="rule-place"
        data-place={p.propertyId}
      >
        <ListingThumb property={{ title: p.name, photoUrl: p.photoUrl }} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">
            <bdi>{p.name}</bdi>
          </span>
          {p.city ? <span className="block truncate text-xs text-muted">{p.city}</span> : null}
        </span>
        <span className="min-w-0 space-y-1 text-sm max-lg:col-span-2">
          {words.length > 0 ? (
            words.map((w) => (
              <span key={w} className="block">
                {w}
              </span>
            ))
          ) : (
            <span className="block text-muted">{t("none")}</span>
          )}
        </span>
        <span className="text-sm max-lg:col-span-2 lg:text-end">
          {p.last !== null && p.first <= p.last ? (
            <>
              <span className="text-xs text-muted lg:block lg:text-end">{t("bookable")}</span>{" "}
              <span className="font-medium tabular-nums" data-testid="bookable">
                {t("fromTo", { first: date(p.first), last: date(p.last) })}
              </span>
            </>
          ) : (
            <span className="text-xs text-muted">{t("notBookable")}</span>
          )}
        </span>
      </button>
    </li>
  );
}
