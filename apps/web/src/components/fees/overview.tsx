"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { saveChargesAction } from "@/app/(console)/calendar/fees/fees.actions";
import { ListingThumb } from "@/components/listing-thumb";
import { Refreshing } from "@/components/refreshing";
import { Input, Select, useToast } from "@/components/ui";
import { channelNameOf } from "@/lib/channels";
import { exactMoney, listed } from "@/lib/format";
import { AirbnbChip } from "./airbnb";
import { UnsentMarkups } from "./channels";
import { ChargesEditor, type Unsaved } from "./editor";
import { EXAMPLE_NIGHTS, examplePrice, FIRST_EXAMPLE, type ExampleStay } from "./example";
import { MarkupChip, markupList } from "./markup";
import type { ChargesChange, FeePlace, FeesOverview, SaveAnswer } from "./types";
import { discountList, feeList, taxList } from "./words";

/** Every place with what a stay there pays on top, and the same example stay priced at each. */
export function FeesPageBody({
  overview: { places, today, can },
  open: first,
}: {
  overview: FeesOverview;
  /** The place a link from its settings or its calendar opens at once. */
  open?: string;
}) {
  const t = useTranslations("feesPage");
  const tp = useTranslations("perPlace");
  const locale = useLocale();
  const router = useRouter();
  const [toast, show] = useToast();
  const [q, setQ] = useState("");
  const [stay, setStay] = useState<ExampleStay>(FIRST_EXAMPLE);
  const [open, setOpen] = useState<{ id: string; unsaved: Unsaved | null } | null>(
    first && places.some((p) => p.propertyId === first) ? { id: first, unsaved: null } : null,
  );
  const editing = open && places.find((p) => p.propertyId === open.id);
  const guests = Math.max(...places.map((p) => p.maxGuests), 2);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return places
      .filter((p) => !needle || `${p.name} ${p.city ?? ""}`.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
  }, [places, q, locale]);

  const undo = async (before: ChargesChange[]) => {
    const r = await saveChargesAction(before).catch((): SaveAnswer => ({ ok: false }));
    // what was already sent to Airbnb stays there: leaving only stops the next sending
    const left = before.some((b) => b.airbnb === false);
    show({
      text: r.ok ? (left ? t("undoneAirbnb") : tp("undone")) : tp("failed"),
      ...(r.ok ? {} : { error: true }),
    });
    router.refresh();
  };
  const [telling, tell] = useTransition();
  const saved = (place: FeePlace | null, r: Extract<SaveAnswer, { ok: true }>) => {
    setOpen(null);
    // telling a channel again changes nothing here, so there is nothing to take back
    const undoable = r.before.some((b) => Object.keys(b).length > 1);
    show({
      text: [
        r.places === 1 && place
          ? tp("saved", { place: place.name })
          : tp("savedMany", { count: r.places }),
        ...(r.toAirbnb > 0 ? [t("toAirbnb")] : []),
        ...(r.told.length > 0
          ? [t("adds.told", { channels: listed(r.told.map(channelNameOf), locale) })]
          : []),
      ].join(" "),
      ...(undoable ? { action: { label: tp("undo"), run: () => undo(r.before) } } : {}),
    });
    router.refresh();
  };
  const sendUnsent = (changes: ChargesChange[]) =>
    tell(async () => {
      const r = await saveChargesAction(changes).catch((): SaveAnswer => ({ ok: false }));
      if (r.ok) saved(null, r);
      else show({ text: tp("failed"), error: true });
    });

  return (
    <>
      {toast}
      <Refreshing
        active={places.some(
          (p) =>
            p.airbnb?.follows?.state === "sending" || p.adds.some((a) => a.state === "sending"),
        )}
      />
      {can.change ? <UnsentMarkups places={places} busy={telling} onSend={sendUnsent} /> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        {places.length > 5 ? (
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tp("search")}
            aria-label={tp("search")}
            className="sm:max-w-64"
          />
        ) : null}
        <span className="flex flex-wrap items-center gap-2 text-sm sm:ms-auto">
          <span className="text-muted">{t("example.for")}</span>
          <Select
            aria-label={t("example.nights")}
            value={String(stay.nights)}
            onChange={(v) => setStay({ ...stay, nights: Number(v) })}
            options={EXAMPLE_NIGHTS.map((n) => ({
              value: String(n),
              label: t("nights", { count: n }),
            }))}
            testId="list-nights"
          />
          <Select
            aria-label={t("example.guests")}
            value={String(stay.guests)}
            onChange={(v) => setStay({ ...stay, guests: Number(v) })}
            options={Array.from({ length: guests }, (_, i) => ({
              value: String(i + 1),
              label: t("guests", { count: i + 1 }),
            }))}
          />
        </span>
      </div>
      <ul
        className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface"
        data-testid="fee-places"
      >
        {shown.map((p) => (
          <PlaceRow
            key={p.propertyId}
            place={p}
            stay={stay}
            today={today}
            onOpen={() => setOpen({ id: p.propertyId, unsaved: null })}
          />
        ))}
        {shown.length === 0 ? (
          <li className="px-5 py-8 text-center text-sm text-muted">{tp("noMatch")}</li>
        ) : null}
      </ul>
      <p className="text-xs leading-relaxed text-muted">{t("listNote")}</p>
      {editing ? (
        <ChargesEditor
          key={editing.propertyId}
          place={editing}
          places={places}
          today={today}
          can={can}
          start={open.unsaved}
          onClose={(unsaved) => {
            setOpen(null);
            if (unsaved)
              show({
                text: tp("notSaved", { place: editing.name }),
                action: {
                  label: tp("reopen"),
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

function PlaceRow({
  place: p,
  stay,
  today,
  onOpen,
}: {
  place: FeePlace;
  stay: ExampleStay;
  today: string;
  onOpen: () => void;
}) {
  const t = useTranslations("feesPage");
  const tf = useTranslations("fees");
  const locale = useLocale();
  const w = (k: string, v?: Record<string, string | number>) => t(k, v);
  const fees = feeList(p.fees, p.currency, (k, v) => tf(k, v), locale);
  const lines = [
    { key: "fees", items: fees, none: t("noFees") },
    { key: "discounts", items: discountList(p.discounts, w, locale), none: null },
    { key: "taxes", items: taxList(p.taxes, p.currency, w, locale), none: null },
    { key: "markup", items: markupList(p.adds, locale), none: null },
  ];
  const priced = p.nightMinor === null ? null : examplePrice(p, p, stay, today);
  const heads = Math.min(stay.guests, p.maxGuests);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-2 px-4 py-4 text-start hover:bg-background focus-visible:-outline-offset-2 sm:px-5 lg:grid-cols-[auto_minmax(0,15rem)_minmax(0,1fr)_auto]"
        data-testid="fee-place"
        data-place={p.propertyId}
      >
        <ListingThumb property={{ title: p.name, photoUrl: p.photoUrl }} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">
            <bdi>{p.name}</bdi>
          </span>
          {p.city ? <span className="block truncate text-xs text-muted">{p.city}</span> : null}
          <span className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">
            {p.airbnb ? <AirbnbChip at={p.airbnb} /> : null}
            <MarkupChip adds={p.adds} />
          </span>
        </span>
        <span className="min-w-0 space-y-1 text-sm max-lg:order-last max-lg:col-span-3">
          {lines.map((l) =>
            l.items.length > 0 ? (
              <span
                key={l.key}
                className={l.key === "taxes" || l.key === "markup" ? "block text-muted" : "block"}
              >
                {l.items.map((x, i) => (
                  <span key={x}>
                    {i > 0 ? <span className="text-muted"> · </span> : null}
                    <bdi>{x}</bdi>
                  </span>
                ))}
              </span>
            ) : l.none ? (
              <span key={l.key} className="block text-muted">
                {l.none}
              </span>
            ) : null,
          )}
        </span>
        <span className="text-end">
          {priced ? (
            <>
              <span className="block text-sm font-bold tabular-nums" data-testid="place-total">
                <bdi dir="ltr">{exactMoney(priced.totalMinor, p.currency, locale)}</bdi>
              </span>
              <span className="block text-xs text-muted">
                {t("stayOf", { nights: stay.nights, guests: heads })}
              </span>
            </>
          ) : (
            <span className="text-xs text-muted">{t("noPrices")}</span>
          )}
        </span>
      </button>
    </li>
  );
}
