"use client";

import { useOptimistic, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ROOM_STATES, type RoomState } from "@pms/core";
import Link from "@/components/link";
import { Dotted } from "@/components/dotted";
import {
  Button,
  Card,
  Chip,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  Select,
} from "@/components/ui";
import { nightsBetween, shortStay } from "@/lib/format";
import { unblockRoomAction } from "../../calendar/rooms.actions";
import { useChange, type Change } from "@/components/use-change";
import type { NightsOffSale, RoomNow } from "@/server/rooms";
import { BlockDialog } from "./block-dialog";
import { restoreBlockAction, roomStateAction } from "./blocks.actions";

/** From this many rooms on, finding one by name beats reading the list. */
const MANY = 12;

export function Rooms({ rooms, blocks }: { rooms: RoomNow[]; blocks: NightsOffSale[] }) {
  const t = useTranslations("rooms");
  const to = useTranslations("operations");
  const { toast, busy, change } = useChange();
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={to("blocksTitle")}
        description={t("lead")}
        actions={
          rooms.length > 0 && (
            <Button onClick={() => setAdding(true)} data-testid="block-open">
              {t("open")}
            </Button>
          )
        }
      />
      <OffSale blocks={blocks} busy={busy} change={change} />
      {rooms.length > 0 && <States rooms={rooms} busy={busy} change={change} />}
      {adding && <BlockDialog rooms={rooms} change={change} onClose={() => setAdding(false)} />}
      {toast}
    </div>
  );
}

/** Nights that nobody can book, the next ones first. */
function OffSale({
  blocks,
  busy,
  change,
}: {
  blocks: NightsOffSale[];
  busy: boolean;
  change: Change;
}) {
  const t = useTranslations("rooms");
  const to = useTranslations("operations");
  const tb = useTranslations("stays.block");
  const locale = useLocale();
  const [shown, drop] = useOptimistic(blocks, (list, id: string) =>
    list.filter((b) => b.id !== id),
  );
  const free = (b: NightsOffSale, nights: string) => {
    const at = { propertyId: b.propertyId, blockId: b.id };
    change(() => unblockRoomAction(at), t("freed", { room: b.place, nights }), {
      meanwhile: () => drop(b.id),
      back: async () => {
        const r = await restoreBlockAction(at);
        if (!r.ok) throw new Error("taken");
      },
    });
  };
  return (
    <Card title={t("offSale")} description={t("offSaleLead")}>
      {shown.length === 0 ? (
        <EmptyState title={t("none")} description={t("noneHint")} />
      ) : (
        <ul className="-my-3 divide-y divide-border text-sm" data-testid="blocks">
          {shown.map((b) => {
            const nights = shortStay(b.from, b.lastNight, locale);
            return (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/calendar?propertyId=${b.propertyId}&from=${b.from}`}
                      className="font-semibold hover:underline"
                    >
                      <bdi>{b.place}</bdi>
                    </Link>
                    <span>
                      {nights}{" "}
                      <span className="text-muted">
                        ({t("nights", { n: nightsBetween(b.from, b.lastNight) + 1 })})
                      </span>
                    </span>
                    {b.now && <Chip color="accent">{t("now")}</Chip>}
                    {!b.offSale && <Chip>{t("stillOnSale")}</Chip>}
                  </span>
                  <span className="text-muted wrap-anywhere">
                    <Dotted
                      parts={[
                        b.link
                          ? t("closedOn", { site: b.link.name })
                          : to.has(`blockReason.${b.reason}`)
                            ? to(`blockReason.${b.reason}`)
                            : t("otherReason"),
                        b.owner,
                        b.anyRoom ? t("anyRoom") : null,
                        b.note,
                        b.repairId && (
                          <Link
                            key="repair"
                            href={`/maintenance?issue=${b.repairId}`}
                            className="underline"
                          >
                            {t("repair")}
                          </Link>
                        ),
                      ]}
                    />
                  </span>
                </div>
                {b.link ? (
                  <LinkButton
                    href={`/channels/calendars/${b.link.id}`}
                    variant="outline"
                    size="sm"
                    aria-label={t("linkedOf", { room: b.place, nights })}
                  >
                    {t("linked")}
                  </LinkButton>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={t("freeOf", { room: b.place, nights })}
                    onClick={() => free(b, nights)}
                    data-testid="block-free"
                  >
                    {tb("free")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** What state each room is in; a choice saves itself, and the way back is one press. */
function States({ rooms, busy, change }: { rooms: RoomNow[]; busy: boolean; change: Change }) {
  const t = useTranslations("rooms");
  const to = useTranslations("operations");
  const [only, setOnly] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [now, put] = useOptimistic(rooms, (list, r: { id: string; state: string }) =>
    list.map((x) => (x.id === r.id ? { ...x, state: r.state } : x)),
  );
  const word = (state: string) => (to.has(`unitState.${state}`) ? to(`unitState.${state}`) : state);
  const set = (r: RoomNow, state: RoomState) => {
    const at = { propertyId: r.propertyId, unitId: r.id };
    // the answer says how many stays an out-of-order room still has, so the words wait for it
    let stays = 0;
    change(
      async () => {
        stays = (await roomStateAction({ ...at, state })).stays;
      },
      () =>
        state === "out_of_order"
          ? t("saidOffSale", { room: r.name, n: stays })
          : t("said", { room: r.name, state: word(state) }),
      {
        meanwhile: () => put({ id: r.id, state }),
        back: () => roomStateAction({ ...at, state: r.state as RoomState }),
      },
    );
  };
  const counts = ROOM_STATES.map((s) => ({ s, n: now.filter((r) => r.state === s).length }));
  const wanted = find.trim().toLocaleLowerCase();
  const shown = now.filter(
    (r) =>
      (only === null || r.state === only) &&
      (wanted === "" || r.name.toLocaleLowerCase().includes(wanted)),
  );
  return (
    <Card title={t("states")} description={t("statesLead")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("show")}>
          {[{ s: null, n: now.length }, ...counts.filter((c) => c.n > 0 || c.s === only)].map(
            ({ s, n }) => (
              <button
                key={s ?? "all"}
                type="button"
                aria-pressed={only === s}
                onClick={() => setOnly(s)}
                data-testid={`state-${s ?? "all"}`}
                className={
                  "inline-flex h-8.5 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold pointer-coarse:min-h-11 " +
                  (only === s
                    ? "bg-foreground text-background"
                    : "border border-border bg-surface text-muted hover:text-foreground")
                }
              >
                {s === null ? t("all") : word(s)}
                <span className="tabular-nums">{n}</span>
              </button>
            ),
          )}
          {rooms.length >= MANY && (
            <Input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder={t("find")}
              aria-label={t("find")}
              className="h-8.5 w-full sm:ms-auto sm:w-56"
              data-testid="room-find"
            />
          )}
        </div>
        {shown.length === 0 ? (
          <p className="text-sm text-muted">{t("noMatch")}</p>
        ) : (
          <ul className="grid gap-x-10 text-sm lg:grid-cols-2" data-testid="room-states">
            {shown.map((r) => (
              <li
                key={r.id}
                data-room={r.name}
                className="flex items-center justify-between gap-3 border-t border-border py-2"
              >
                <bdi className="min-w-0 wrap-anywhere">{r.name}</bdi>
                <Select
                  name="status"
                  size="sm"
                  className="w-44 shrink-0"
                  value={r.state}
                  disabled={busy}
                  onChange={(s) => set(r, s as RoomState)}
                  aria-label={t("stateOf", { room: r.name })}
                >
                  {ROOM_STATES.map((s) => (
                    <option key={s} value={s}>
                      {word(s)}
                    </option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
