"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { placeCodeAction } from "@/app/(console)/properties/getting-in/getting-in.actions";
import { CoveredCode } from "@/components/doors/covered-code";
import { DoorsToDo } from "@/components/doors/to-do";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { ListingThumb } from "@/components/listing-thumb";
import { Alert, Button, cn, Input, LinkButton } from "@/components/ui";
import { useChange } from "@/components/use-change";
import { dateThere, dayMonthYear } from "@/lib/format";
import type { GettingInPage, PlaceWays, ShownWay, Teller } from "@/server/getting-in";
import type { Draft } from "./draft";
import { WayInEditor } from "./editor";

/** Every place with how guests get into it, what the doors still have to learn, and who tells. */
export function GettingIn({
  page: { places, toSet, toTakeOff, teller, may },
  open: first,
}: {
  page: GettingInPage;
  /** The place a link from its page or from a message opens at once. */
  open?: string;
}) {
  const t = useTranslations("wayIn");
  const tp = useTranslations("perPlace");
  const locale = useLocale();
  const { toast, busy, change, show } = useChange();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<{
    id: string;
    resumed: Draft | null;
    like: Draft | null;
    after: string | null;
  } | null>(
    first && may.change && places.some((p) => p.id === first)
      ? { id: first, resumed: null, like: null, after: null }
      : null,
  );
  const editing = open && places.find((p) => p.id === open.id);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const found = needle
      ? places.filter((p) => `${p.title} ${p.city ?? ""}`.toLowerCase().includes(needle))
      : places;
    return { unsaid: found.filter((p) => !p.own), said: found.filter((p) => p.own) };
  }, [places, q]);
  const unsaid = places.filter((p) => !p.own);
  const begin = (id: string): void => setOpen({ id, resumed: null, like: null, after: null });
  const rows = (of: PlaceWays[], title: string | null) =>
    of.length > 0 ? (
      <section className="space-y-2.5">
        {title ? <h2 className="text-sm font-bold">{title}</h2> : null}
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {of.map((p) => (
            <PlaceRow key={p.id} place={p} mayChange={may.change} onOpen={() => begin(p.id)} />
          ))}
        </ul>
      </section>
    ) : null;

  return (
    <>
      {toast}
      {places.some((p) => p.own) ? <TellerLine teller={teller} mayChange={may.messages} /> : null}
      <DoorsToDo
        toSet={toSet}
        toTakeOff={toTakeOff}
        mayChange={may.change}
        change={change}
        busy={busy}
      />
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
      <div className="space-y-5" data-testid="way-places">
        {rows(shown.unsaid, t("unsaid", { n: shown.unsaid.length }))}
        {rows(shown.said, unsaid.length > 0 ? t("said") : null)}
        {shown.unsaid.length + shown.said.length === 0 ? (
          <p className="rounded-card border border-border bg-surface px-5 py-8 text-center text-sm text-muted">
            {tp("noMatch")}
          </p>
        ) : null}
      </div>
      {editing ? (
        <WayInEditor
          key={editing.id}
          place={editing}
          places={places}
          teller={teller}
          language={places.find((p) => p.own)?.own?.mainLocale ?? locale}
          resumed={open.resumed}
          like={open.like}
          after={open.after}
          more={unsaid.some((p) => p.id !== editing.id)}
          onClose={(unsaved) => {
            setOpen(null);
            if (unsaved)
              show({
                text: tp("notSaved", { place: editing.title }),
                action: {
                  label: tp("reopen"),
                  run: () => {
                    show(null);
                    setOpen({ id: editing.id, resumed: unsaved, like: null, after: null });
                  },
                },
              });
          }}
          onSaved={(changes, like) => {
            const next = like && unsaid.find((p) => p.id !== editing.id);
            if (next) {
              setOpen({ id: next.id, resumed: null, like, after: editing.title });
              return;
            }
            setOpen(null);
            show({
              text:
                changes.length > 1
                  ? tp("savedMany", { count: changes.length })
                  : changes[0]?.own === null
                    ? t("gone", { place: editing.title })
                    : tp("saved", { place: editing.title }),
            });
          }}
        />
      ) : null}
    </>
  );
}

/** Which message tells guests their code; without one they would stand in front of the door. */
function TellerLine({ teller, mayChange }: { teller: Teller | null; mayChange: boolean }) {
  const t = useTranslations("wayIn.teller");
  if (teller?.enabled)
    return (
      <p className="text-sm text-muted" data-testid="teller" data-state="on">
        {t.rich("on", {
          name: teller.name,
          a: (chunks) =>
            mayChange ? (
              <Link
                href={`/inbox/automation/${teller.id}`}
                className="font-semibold text-accent hover:underline"
              >
                <bdi>{chunks}</bdi>
              </Link>
            ) : (
              <bdi className="font-semibold">{chunks}</bdi>
            ),
        })}
      </p>
    );
  return (
    <Alert tone="warning" live={false} data-testid="teller" data-state={teller ? "off" : "none"}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <span className="min-w-0 flex-1 basis-64">
          {teller ? t("off", { name: teller.name }) : t("none")}
        </span>
        {mayChange ? (
          <LinkButton
            size="sm"
            href={teller ? `/inbox/automation/${teller.id}` : "/inbox/automation/new?kind=code"}
          >
            {teller ? t("switch") : t("add")}
          </LinkButton>
        ) : null}
      </div>
    </Alert>
  );
}

/** What a guest reads first, in the language the host wrote it in. */
const mainNote = (w: ShownWay): string =>
  w.notes[w.mainLocale]?.trim() || Object.values(w.notes)[0]?.trim() || "";

function PlaceRow({
  place: p,
  mayChange,
  onOpen,
}: {
  place: PlaceWays;
  mayChange: boolean;
  onOpen: () => void;
}) {
  const t = useTranslations("wayIn");
  const td = useTranslations("doors");
  const locale = useLocale();
  const { own } = p;
  const withCode = p.rooms.filter((r) => r.way);
  const each = withCode.some((r) => r.way?.way === "per_guest");
  const note = own ? mainNote(own) : "";
  return (
    <li
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-2.5 px-4 py-4 sm:px-5 lg:grid-cols-[auto_minmax(0,14rem)_minmax(0,1fr)_auto]"
      data-testid="way-place"
      data-place={p.id}
      data-way={own?.way ?? "none"}
    >
      <ListingThumb property={p} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold">
          <bdi>{p.title}</bdi>
        </span>
        {p.city ? (
          <span className="block truncate text-xs text-muted">
            <bdi>{p.city}</bdi>
          </span>
        ) : null}
      </span>
      <div
        className={cn(
          "min-w-0 space-y-1 text-sm max-lg:order-last max-lg:col-span-3",
          !own && "text-muted",
        )}
      >
        {own ? (
          <>
            <p className="font-semibold">{t(`ways.${own.way}`)}</p>
            {own.way === "fixed" && own.codeMasked ? (
              <p className="flex flex-wrap items-baseline gap-x-2.5">
                <span className="text-muted">
                  {td(own.opens === "key_box" ? "keyBox" : "front")}
                </span>
                <CoveredCode
                  key={own.since}
                  masked={own.codeMasked}
                  read={() => placeCodeAction({ propertyId: p.id, wayId: own.id })}
                  what={p.title}
                />
              </p>
            ) : null}
            {own.way === "fixed" ? (
              <p className="text-xs text-muted">
                <Dotted
                  parts={[
                    t("since", { date: dayMonthYear(dateThere(own.since, p.timezone), locale) }),
                    t("told", { n: own.told }),
                  ]}
                />
              </p>
            ) : own.way === "per_guest" ? (
              <p className="text-xs text-muted">
                {t(`by.${own.setter}`, { n: own.digits, opens: own.opens })}
              </p>
            ) : null}
            {note ? (
              <p dir="auto" className="line-clamp-2 text-muted">
                {note}
              </p>
            ) : (
              <p className="text-warning-soft-foreground">{t("noNote")}</p>
            )}
            {withCode.length > 0 ? (
              <details className="group">
                <summary className="cursor-pointer text-muted hover:text-foreground">
                  {each
                    ? t("roomsNew")
                    : t("roomsOwn", { n: withCode.length, total: p.rooms.length })}
                </summary>
                <ul className="mt-2 space-y-1.5" data-testid="room-codes">
                  {withCode.map((r) => (
                    <li key={r.unitId} className="flex flex-wrap items-baseline gap-x-3">
                      <bdi className="font-medium">{r.name}</bdi>
                      {r.way?.codeMasked ? (
                        <CoveredCode
                          key={r.way.since}
                          masked={r.way.codeMasked}
                          read={() => placeCodeAction({ propertyId: p.id, wayId: r.way!.id })}
                          what={`${p.title}, ${r.name}`}
                        />
                      ) : (
                        <span className="text-muted">{t("roomSees")}</span>
                      )}
                      {r.way && mainNote(r.way) ? (
                        <bdi className="text-xs text-muted">{mainNote(r.way)}</bdi>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : (
          t("none")
        )}
      </div>
      {mayChange ? (
        <Button
          size="sm"
          variant={own ? "secondary" : "primary"}
          onClick={onOpen}
          aria-label={t(own ? "changeOf" : "sayOf", { place: p.title })}
          data-testid="way-open"
        >
          {own ? t("change") : t("say")}
        </Button>
      ) : (
        <span />
      )}
    </li>
  );
}
