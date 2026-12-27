"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, Checkbox, Dialog, EmptyState, LinkButton } from "@/components/ui";
import { undoPrices } from "@/components/smart-pricing/undo";
import {
  channelLabel,
  colon,
  day,
  elapsed,
  listed,
  money,
  nightsBetween,
  commas,
} from "@/lib/format";
import { placeName } from "@/lib/place";
import { useRemembered } from "@/lib/use-remembered";
import type { EmptyPlace, TodayView, WaitingGuest } from "@/server/today";
import { moveRoomsAction } from "@/app/(console)/calendar/rooms.actions";
import { resolveUnmappedAction } from "@/app/(console)/reservations/reservations.actions";
import {
  emptyNightsAction,
  giveRepairAction,
  sendAgainAction,
  setEmptyNightsAction,
  waitingGuestsAction,
} from "@/app/(console)/today.actions";
import { CleansRow, useCleans } from "./cleaners";
import { useFixes } from "./fixes";
import { GuestsPanel } from "./guests";
import { changesOf, type How } from "./lower";
import { NeedRow } from "./need-row";
import { PricesPanel } from "./prices";
import { RoomsPanel } from "./rooms";

/** A thing that is settled on a page of its own: a double booking, a statement, an alert. */
export interface LinkNeed {
  key: string;
  /** What it is, where there can be several of a kind. */
  id?: string;
  title: string;
  sub: string;
  href: string;
  cta: string;
  /** Its time runs out today, or two families are on their way to one door: above everything else. */
  first?: boolean;
  tone?: "danger" | "warning";
  alert?: boolean;
}

type Kind = "unmapped" | "repairs" | "cleaners" | "rooms" | "sync" | "prices";

/**
 * Needs you (spec 11 §11.2a): what the coming week still wants from somebody, each with its fix
 * worked out. One press does it, the details are one press away, and every fix can be undone.
 */
export function NeedsYou({
  view,
  links,
  more,
}: {
  view: TodayView;
  links: readonly LinkNeed[];
  /** Alerts left out here because the list would get long. */
  more: number;
}) {
  const t = useTranslations("today");
  const locale = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const { toast, busy, failed, run, load, doneRows } = useFixes<Kind>({
    onDone: (key) => setOpen((o) => (o === key ? null : o)),
  });
  const cleans = useCleans(view.cleaners);
  const [priced, setPriced] = useState<EmptyPlace[] | null>(null);
  const [how, setHow] = useState<How>("tips");
  const [skip, setSkip] = useState<ReadonlySet<string>>(new Set());
  const [guests, setGuests] = useState<WaitingGuest[] | null>(null);
  const [settling, setSettling] = useState(false);
  const [notPrices, hidePrices] = useRemembered(`today.not.prices.${view.today}`, false);
  const [notTips, hideTips] = useRemembered(`today.not.tips.${view.today}`, false);
  const { can } = view;

  // ---- the fixes ---------------------------------------------------------------------------

  const people = new Map(view.repairs?.people.map((p) => [p.id, p.name]) ?? []);
  const assignCleans = () => run("cleaners", "cleaners", cleans.assign);

  const places = view.rooms?.places ?? [];
  const moves = places.flatMap((p) => p.moves);
  const roomless = moves.length + places.reduce((n, p) => n + p.left.length, 0);
  const giveRooms = () =>
    run("rooms", "rooms", async () => {
      const back: Array<Parameters<typeof moveRoomsAction>[0]> = [];
      const refused: string[] = [];
      let given = 0;
      for (const p of places.filter((x) => x.moves.length > 0)) {
        const r = await moveRoomsAction({
          propertyId: p.propertyId,
          moves: p.moves.map((m) => ({ bookingRoomId: m.bookingRoomId, unitId: m.unitId })),
        });
        if (!r.ok) {
          refused.push(p.place);
          continue;
        }
        given += p.moves.length;
        back.push({ propertyId: p.propertyId, moves: r.undo });
      }
      return {
        text: t("rooms.done", { n: given }),
        note:
          refused.length > 0 ? t("rooms.refused", { place: listed(refused, locale) }) : undefined,
        undo:
          back.length > 0
            ? async () => {
                for (const b of back) await moveRoomsAction(b);
                return undefined;
              }
            : undefined,
      };
    });

  const broken = view.sync?.places ?? [];
  const wrong = broken.reduce((n, p) => n + p.refused + p.different, 0);
  const resend = () =>
    run("sync", "sync", async () => {
      let n = 0;
      for (const p of broken) n += await sendAgainAction({ propertyId: p.propertyId });
      return { text: t("sync.done", { n }) };
    });

  const loadPrices = () =>
    priced ? Promise.resolve() : load("prices", async () => setPriced(await emptyNightsAction()));
  const lowerPrices = (by: How, without: ReadonlySet<string>) =>
    run("prices", "prices", async () => {
      const r = await setEmptyNightsAction({
        how: by === "tips" ? "tips" : "mine",
        nights: changesOf(priced ?? [], by, without),
      });
      // what is on screen was worked out from the old prices
      setPriced(null);
      setSkip(new Set());
      return {
        text: t("prices.done", { n: r.nights }),
        note: r.changed > 0 ? t("prices.changed", { n: r.changed }) : undefined,
        undo:
          r.undo.length > 0
            ? async () => {
                if (!(await undoPrices(r.undo))) throw new Error("not undone");
                return undefined;
              }
            : undefined,
      };
    });

  const toggle = (key: string, read?: () => Promise<void>) => {
    setOpen((o) => (o === key ? null : key));
    if (open !== key) void read?.();
  };

  // ---- the lines ---------------------------------------------------------------------------

  const lines: ReactNode[] = [];
  let things = 0;
  const add = (line: ReactNode) => {
    lines.push(line);
    things += 1;
  };
  const doneOf = (kind: Kind) => lines.push(...doneRows(kind));

  const elsewhere = (l: LinkNeed) =>
    add(
      <NeedRow
        key={l.key}
        id={l.id ?? l.key}
        tone={l.tone ?? "warning"}
        title={l.title}
        sub={l.sub || null}
        actions={
          <LinkButton href={l.href} size="sm">
            {l.cta}
          </LinkButton>
        }
      />,
    );
  for (const l of links.filter((x) => x.first)) elsewhere(l);

  doneOf("unmapped");
  for (const b of view.unmapped?.bookings ?? []) {
    const key = `unmapped-${b.bookingId}`;
    const only = can.map ? b.only : null;
    add(
      <NeedRow
        key={key}
        id="unmapped"
        tone="danger"
        title={t("unmapped.title", { channel: channelLabel(b.channel, t("direct")) })}
        sub={t("unmapped.sub", {
          place: b.place,
          day: day(b.arrivalDate, locale),
          nights: nightsBetween(b.arrivalDate, b.departureDate),
        })}
        error={failed[key]}
        actions={
          <>
            {only ? (
              <Button
                size="sm"
                disabled={busy !== null}
                onClick={() =>
                  void run("unmapped", key, async () => {
                    const fd = new FormData();
                    fd.set("bookingId", b.bookingId);
                    fd.set("propertyId", b.propertyId);
                    fd.set("pick", `${only.roomTypeId}|${only.ratePlanId}`);
                    await resolveUnmappedAction(fd);
                    return { text: t("unmapped.done", { room: only.title }) };
                  })
                }
              >
                {busy === key ? t("working") : t("unmapped.put", { room: only.title })}
              </Button>
            ) : null}
            <LinkButton
              href="/reservations/unmapped"
              size="sm"
              variant={only ? "ghost" : "secondary"}
            >
              {t("unmapped.choose")}
            </LinkButton>
          </>
        }
      />,
    );
  }

  const g = view.guests;
  // the last answer sent from here can still be taken back: its line stays until it is closed
  if (g && (g.waiting > 0 || open === "guests"))
    add(
      <NeedRow
        key="guests"
        id="guests"
        tone={g.late > 0 ? "danger" : "warning"}
        title={t("guests.title", { n: g.waiting })}
        sub={
          <Dotted
            parts={[
              g.late > 0 ? t("guests.late", { n: g.late }) : null,
              g.since
                ? t("guests.longest", { ago: elapsed(g.since, new Date(view.now), locale) })
                : null,
              listed(g.names, locale),
            ]}
          />
        }
        error={failed["guests"]}
        open={open === "guests"}
        toggleLabel={t("guests.answer")}
        onToggle={() => {
          setGuests(null);
          toggle("guests", () =>
            load("guests", async () => setGuests(await waitingGuestsAction())),
          );
        }}
      >
        {guests ? (
          <GuestsPanel guests={guests} waiting={g.waiting} canSend={can.answer} />
        ) : failed["guests"] ? null : (
          <p className="text-sm text-muted">{t("guests.loading")}</p>
        )}
      </NeedRow>,
    );

  doneOf("repairs");
  for (const r of view.repairs?.repairs ?? []) {
    const key = `repair-${r.id}`;
    const what =
      r.description.length > 90 ? `${r.description.slice(0, 88).trimEnd()}…` : r.description;
    const give = (to: string) =>
      void run("repairs", key, async () => {
        const ok = await giveRepairAction({ issueId: r.id, to, from: null });
        return ok
          ? {
              text: t("repairs.done", { name: people.get(to) ?? "", what }),
              undo: async () => {
                await giveRepairAction({ issueId: r.id, to: null, from: to });
                return undefined;
              },
            }
          : { text: t("repairs.gone") };
      });
    add(
      <NeedRow
        key={key}
        id="repair"
        tone={r.severity === "urgent" || r.severity === "high" ? "danger" : "warning"}
        title={<span dir="auto">{what}</span>}
        sub={
          <Dotted
            parts={[
              placeName(r.propertyTitle, r.unitName),
              t("guests.ago", { ago: elapsed(r.createdAt, new Date(view.now), locale) }),
            ]}
          />
        }
        error={failed[key]}
        open={open === key}
        toggleLabel={can.repair ? t("repairs.give") : t("repairs.see")}
        {...(can.repair ? { onToggle: () => toggle(key) } : {})}
        actions={
          can.repair ? null : (
            <LinkButton href={`/maintenance?issue=${r.id}`} size="sm">
              {t("repairs.see")}
            </LinkButton>
          )
        }
      >
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("repairs.who", { what })}>
          {(view.repairs?.people ?? []).map((p) => (
            <Button
              key={p.id}
              variant="secondary"
              size="sm"
              disabled={busy !== null}
              onClick={() => give(p.id)}
              data-testid="repair-person"
            >
              {p.id === view.repairs?.me ? t("you", { name: p.name }) : p.name}
            </Button>
          ))}
        </div>
      </NeedRow>,
    );
  }

  doneOf("cleaners");
  if (view.cleaners && view.cleaners.cleans.length > 0)
    add(
      <CleansRow
        key="cleaners"
        cleans={cleans}
        canAssign={can.clean}
        onAssign={() => void assignCleans()}
        onSkip={(c) => void run("cleaners", "skip", cleans.skip(c))}
        open={open === "cleaners"}
        onToggle={() => toggle("cleaners")}
        busy={busy === "cleaners" ? "this" : busy ? "other" : null}
        error={failed["cleaners"] ?? failed["skip"]}
      />,
    );

  doneOf("rooms");
  if (view.rooms && roomless > 0)
    add(
      <NeedRow
        key="rooms"
        id="rooms"
        tone="warning"
        title={t("rooms.title", { n: roomless })}
        sub={
          <span dir="auto">
            {moves.length > 0
              ? moves
                  .slice(0, 3)
                  .map((m) => t("rooms.in", { guest: m.guest, room: m.room }))
                  .join(" · ")
              : t("rooms.left")}
            {moves.length > 3 ? " …" : ""}
          </span>
        }
        error={failed["rooms"]}
        open={open === "rooms"}
        onToggle={() => toggle("rooms")}
        actions={
          can.rooms && moves.length > 0 && open !== "rooms" ? (
            <Button
              size="sm"
              disabled={busy !== null}
              onClick={() => void giveRooms()}
              data-testid="give-all-rooms"
            >
              {busy === "rooms" ? t("working") : t("rooms.give", { n: moves.length })}
            </Button>
          ) : null
        }
      >
        <RoomsPanel
          need={view.rooms}
          onGive={can.rooms ? () => void giveRooms() : null}
          busy={busy !== null}
        />
      </NeedRow>,
    );

  doneOf("sync");
  if (wrong > 0)
    add(
      <NeedRow
        key="sync"
        id="sync"
        tone="danger"
        title={t("sync.title", { n: wrong })}
        sub={
          <span dir="auto">
            {broken
              .slice(0, 3)
              .map((p) =>
                [
                  p.refused > 0
                    ? t("sync.refused", { place: p.propertyTitle, n: p.refused })
                    : null,
                  p.different > 0
                    ? t("sync.different", { place: p.propertyTitle, n: p.different })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
              )
              .join(" · ")}
          </span>
        }
        error={failed["sync"]}
        actions={
          <>
            {can.resend ? (
              <Button size="sm" disabled={busy !== null} onClick={() => void resend()}>
                {busy === "sync" ? t("working") : t("sync.again")}
              </Button>
            ) : null}
            <LinkButton href="/sync-health" size="sm" variant={can.resend ? "ghost" : "secondary"}>
              {t("sync.see")}
            </LinkButton>
          </>
        }
      />,
    );

  for (const l of links.filter((x) => !x.alert && !x.first)) elsewhere(l);

  doneOf("prices");
  const empty = view.prices;
  const showPrices = empty !== null && empty.nights > 0;
  if (showPrices && !notPrices)
    add(
      <NeedRow
        key="prices"
        id="prices"
        title={t("prices.title", { n: empty.nights })}
        sub={
          empty.places.length > 2
            ? t("prices.places", {
                first: commas(empty.places.slice(0, 2), locale),
                n: empty.places.length - 2,
              })
            : listed(empty.places, locale)
        }
        error={failed["prices"]}
        open={open === "prices"}
        toggleLabel={t("prices.see")}
        detailsFirst
        onToggle={() => toggle("prices", loadPrices)}
        actions={
          <Button variant="ghost" size="sm" onClick={() => hidePrices(true)}>
            {t("notToday")}
          </Button>
        }
      >
        {priced ? (
          <PricesPanel
            places={priced}
            how={how}
            onHow={setHow}
            skip={skip}
            onSkip={(id, on) =>
              setSkip((was) => {
                const next = new Set(was);
                if (on) next.add(id);
                else next.delete(id);
                return next;
              })
            }
            onApply={can.prices ? () => void lowerPrices(how, skip) : null}
            busy={busy !== null}
          />
        ) : failed["prices"] ? null : (
          <p className="text-sm text-muted">{t("prices.loading")}</p>
        )}
      </NeedRow>,
    );
  if (view.tips > 0 && !notTips)
    add(
      <NeedRow
        key="tips"
        id="tips"
        title={t("tips.title", { n: view.tips })}
        sub={t("tips.sub")}
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={() => hideTips(true)}>
              {t("notToday")}
            </Button>
            <LinkButton href="/calendar/pricing" size="sm">
              {t("tips.see")}
            </LinkButton>
          </>
        }
      />,
    );
  for (const l of links.filter((x) => x.alert)) elsewhere(l);

  const hidden = (showPrices && notPrices ? 1 : 0) + (view.tips > 0 && notTips ? 1 : 0);

  // ---- several at once ---------------------------------------------------------------------

  const settleable = [
    can.clean && cleans.picks.length > 0
      ? {
          key: "cleaners",
          label: t("cleaners.assign", { n: cleans.picks.length }),
          sub: commas(
            cleans.share.map((s) => `${s.name} ${String(s.n)}`),
            locale,
          ),
          run: assignCleans,
        }
      : null,
    can.rooms && moves.length > 0
      ? {
          key: "rooms",
          label: t("rooms.give", { n: moves.length }),
          sub: moves.map((m) => t("rooms.in", { guest: m.guest, room: m.room })).join(" · "),
          run: giveRooms,
        }
      : null,
    can.resend && wrong > 0
      ? {
          key: "sync",
          label: t("sync.title", { n: wrong }) + colon(locale) + t("sync.again"),
          sub: "",
          run: resend,
        }
      : null,
  ].filter((x) => x !== null);

  return (
    <Card
      title={t("title")}
      data-testid="action-queue"
      actions={
        settleable.length > 1 ? (
          <Button
            size="sm"
            onClick={() => {
              setSettling(true);
              if (showPrices && can.prices) void loadPrices();
            }}
            disabled={busy !== null}
            data-testid="settle-open"
          >
            {t("settle.open", { n: settleable.length })}
          </Button>
        ) : (
          <span className="text-xs text-muted">{t("things", { n: things })}</span>
        )
      }
    >
      {toast}
      {lines.length === 0 ? (
        <EmptyState title={t("allGood")} description={t("allGoodSub")} className="py-2" />
      ) : (
        <ul className="flex flex-col" data-testid="needs">
          {lines}
        </ul>
      )}
      {more > 0 ? (
        <p className="mt-3 text-[13px]">
          <Link href="/alerts" className="font-semibold text-accent hover:underline">
            {t("moreAlerts", { n: more })}
          </Link>
        </p>
      ) : null}
      {hidden > 0 ? (
        <p className="mt-3 text-[13px] text-muted">
          {t("hidden", { n: hidden })}{" "}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => {
              hidePrices(false);
              hideTips(false);
            }}
          >
            {t("showHidden")}
          </button>
        </p>
      ) : null}
      <Settle
        open={settling}
        onClose={() => setSettling(false)}
        items={settleable}
        prices={
          showPrices && can.prices
            ? { places: priced, run: () => lowerPrices("tips", new Set()) }
            : null
        }
        busy={busy !== null}
      />
    </Card>
  );
}

/** Several fixes with one press, each still its own line afterwards with its own undo. */
function Settle({
  open,
  onClose,
  items,
  prices,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  items: ReadonlyArray<{ key: string; label: string; sub: string; run: () => Promise<boolean> }>;
  prices: { places: EmptyPlace[] | null; run: () => Promise<boolean> } | null;
  busy: boolean;
}) {
  const t = useTranslations("today");
  const locale = useLocale();
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  // prices are what guests pay: they are offered here, but somebody has to tick them
  const [withPrices, setWithPrices] = useState(false);
  const lower = prices?.places ? changesOf(prices.places, "tips", new Set()) : [];
  const ticked = items.filter((i) => !without.has(i.key));
  const n = ticked.length + (withPrices && lower.length > 0 ? 1 : 0);
  const currency = prices?.places?.[0]?.currency ?? "";
  const sameMoney = prices?.places?.every((p) => p.currency === currency) ?? false;
  const range = (of: number[]) => {
    const [a, b] = [Math.min(...of), Math.max(...of)];
    return a === b
      ? money(a, currency, locale)
      : `${money(a, currency, locale)}–${money(b, currency, locale)}`;
  };
  const go = async () => {
    for (const i of ticked) await i.run();
    if (withPrices && lower.length > 0) await prices!.run();
    setWithout(new Set());
    setWithPrices(false);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("settle.title")}
      description={t("settle.lead")}
      testId="settle"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("settle.cancel")}
          </Button>
          <Button onClick={() => void go()} disabled={busy || n === 0} data-testid="settle-go">
            {busy ? t("working") : t("settle.go", { n })}
          </Button>
        </>
      }
    >
      <ul className="flex flex-col gap-3.5">
        {items.map((i) => (
          <li key={i.key}>
            <Checkbox
              checked={!without.has(i.key)}
              disabled={busy}
              onChange={(on) =>
                setWithout((was) => {
                  const next = new Set(was);
                  if (on) next.delete(i.key);
                  else next.add(i.key);
                  return next;
                })
              }
              className="items-start"
            >
              <span>
                <span className="font-semibold">{i.label}</span>
                {i.sub ? <span className="block text-[13px] text-muted">{i.sub}</span> : null}
              </span>
            </Checkbox>
          </li>
        ))}
        {prices ? (
          <li>
            <Checkbox
              checked={withPrices && lower.length > 0}
              disabled={busy || lower.length === 0}
              onChange={setWithPrices}
              className="items-start"
            >
              <span>
                <span className="font-semibold">
                  {prices.places === null
                    ? t("prices.loading")
                    : lower.length > 0
                      ? t("settle.prices", { n: lower.length })
                      : t("settle.pricesNone")}
                </span>
                {lower.length > 0 && sameMoney ? (
                  <span className="block text-[13px] text-muted tabular-nums">
                    {t("prices.insteadOf", {
                      next: range(lower.map((c) => c.toMinor)),
                      now: range(lower.map((c) => c.nowMinor)),
                    })}
                  </span>
                ) : null}
              </span>
            </Checkbox>
          </li>
        ) : null}
      </ul>
    </Dialog>
  );
}
