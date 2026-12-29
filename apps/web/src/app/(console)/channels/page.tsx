import type { ReactNode } from "react";
import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import {
  Alert,
  AnchorButton,
  Card,
  Chip,
  LinkButton,
  PageHeader,
  Stat,
  SubmitButton,
  cn,
} from "@/components/ui";
import { guard } from "@/server/guard";
import { container } from "@/server/container";
import { day, elapsed, commas } from "@/lib/format";
import type { CalendarsAtAGlance } from "@/server/calendar-links";
import { acknowledgeEventAction, loadChannelsOverview, loadHealthBoard } from "./channels.actions";
import { CHANNELS, channelOf, type ChannelKey } from "./channel-meta";
import { IcalCopy } from "./copy-link";
import { EventLine } from "./event-line";
import { RoomsTable } from "./rooms-table";

export async function generateMetadata() {
  const t = await getTranslations("channels");
  return { title: t("title") };
}

const STATES = ["draft", "testing", "mapped", "active", "paused", "error", "removed"];

/**
 * Channels (design canvas board): what is connected and whether every room is assigned, one card
 * per channel with the one action it needs, the calendars of sites that have no connection, and which
 * room is which on each channel. Each connection keeps its own element (data-state) inside its card.
 */
export default async function ChannelsPage({
  searchParams,
}: {
  searchParams: Promise<{ problem?: string }>;
}) {
  const t = await getTranslations("channels");
  const tb = await getTranslations("channels.board");
  const locale = await getLocale();
  const state = (s: string) => t(`states.${STATES.includes(s) ? s : "draft"}`);
  const { problem } = await searchParams;
  const [board, o] = await Promise.all([
    guard(() => loadHealthBoard()),
    guard(() => loadChannelsOverview()),
  ]);
  const appUrl = (await container()).config.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");

  // per channel: its connections and its rooms
  const conns = board.connections.map((c) => ({ ...c, ch: channelOf(c.adapterCode) }));
  const directProps = new Set(o.rooms.filter((r) => r.direct).map((r) => r.propertyId));
  const keys: ChannelKey[] = [
    ...CHANNELS.map((c) => c.key),
    ...(conns.some((c) => c.ch.key === "other") ? (["other"] as const) : []),
  ];
  const roomsFor = (key: ChannelKey) =>
    o.rooms.filter((r) => r.adapterCode && channelOf(r.adapterCode).key === key);
  const unassigned = o.rooms.filter((r) => r.connectionId && r.otaRoomCodes.length === 0);
  const needed = o.rooms.filter((r) => r.connectionId).length;
  const connectedNames = [
    ...new Set([
      ...conns.filter((c) => c.state === "active").map((c) => c.ch.name),
      ...(directProps.size ? [tb("direct")] : []),
    ]),
  ];
  const drift = o.sync.conflictedCells + o.sync.failedCells;

  return (
    <div className="flex flex-col gap-5">
      {problem === "no_live_property" ? (
        <Alert tone="warning" data-testid="no-live-property">
          {t("noLiveProperty")}{" "}
          <Link href="/properties" className="font-semibold underline underline-offset-2">
            {t("goToProperties")}
          </Link>
        </Alert>
      ) : null}
      <PageHeader
        title={t("title")}
        actions={
          <>
            <LinkButton
              href="/channels/connect"
              variant="secondary"
              data-testid="connect-via-channex"
            >
              {tb("otherChannels")}
            </LinkButton>
            <LinkButton href="/channels/new" variant="primary" data-testid="connect-channel">
              <span aria-hidden="true">+</span>
              {tb("connectChannel")}
            </LinkButton>
          </>
        }
      />

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={tb("connected")}
          value={String(connectedNames.length)}
          hint={connectedNames.length ? commas(connectedNames, locale) : tb("connectedNone")}
        />
        <Stat
          label={tb("rooms")}
          value={needed ? tb("roomsOf", { a: needed - unassigned.length, b: needed }) : "—"}
          hint={
            unassigned.length
              ? tb("roomsMissing", { n: unassigned.length })
              : needed
                ? tb("roomsAll")
                : undefined
          }
        />
        <Stat
          label={tb("pending")}
          value={String(o.sync.pendingCells)}
          hint={o.sync.pendingCells ? tb("sending") : tb("queueEmpty")}
        />
        <Stat
          label={tb("lastVerify")}
          value={
            o.sync.lastVerifiedAt
              ? tb("ago", { ago: elapsed(o.sync.lastVerifiedAt, new Date(), locale) })
              : tb("notYet")
          }
          hint={
            drift ? tb("drift", { n: drift }) : o.sync.lastVerifiedAt ? tb("noDrift") : undefined
          }
        />
      </section>

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="health-board">
        {keys.map((key) => {
          const meta =
            key === "other"
              ? { name: tb("otherName"), color: "#4b5553" }
              : CHANNELS.find((c) => c.key === key)!;
          const mine = conns.filter((c) => c.ch.key === key);
          const active = mine.some((c) => c.state === "active");
          const trouble = mine.some((c) => c.state === "error" || c.openP1 > 0 || !c.ready);
          const rooms = roomsFor(key);
          const missing = rooms.filter((r) => r.otaRoomCodes.length === 0);
          const props = new Set(key === "direct" ? directProps : mine.map((c) => c.propertyId))
            .size;
          const status =
            key === "direct"
              ? directProps.size
                ? { label: tb("statusLive"), tone: "success" as const }
                : { label: tb("statusOff"), tone: "default" as const }
              : mine.length === 0
                ? { label: tb("statusNone"), tone: "default" as const }
                : trouble
                  ? { label: tb("statusAttention"), tone: "warning" as const }
                  : active
                    ? { label: tb("statusConnected"), tone: "success" as const }
                    : { label: state(mine[0]!.state), tone: "default" as const };
          const blurb =
            missing.length > 0
              ? tb("notAssigned", {
                  rooms: commas(
                    missing.map((r) => `${r.propertyTitle} · ${r.roomTitle}`),
                    locale,
                  ),
                })
              : mine.length > 0 && (key === "expedia" || key === "vrbo")
                ? tb("blurbConnected")
                : tb(`blurb.${key}`);
          return (
            <Card
              key={key}
              className={cn("flex flex-col gap-2", trouble && "border-warning/60")}
              data-testid={`channel-${key}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-base font-bold">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: meta.color }}
                    aria-hidden="true"
                  />
                  {meta.name}
                </span>
                <Chip size="sm" color={status.tone}>
                  {status.label}
                </Chip>
              </div>
              {props > 0 ? (
                <p className="text-sm font-medium">
                  {key === "direct"
                    ? tb("props", { p: props })
                    : tb("propsRooms", { p: props, r: rooms.length })}
                </p>
              ) : null}
              <p className="text-sm text-muted">{blurb}</p>
              {mine.length > 0 ? (
                <ul className="flex flex-col gap-1 text-xs">
                  {mine.map((c) => (
                    <li
                      key={c.id}
                      data-state={c.state}
                      className="flex items-center justify-between gap-2"
                    >
                      <Link href={`/channels/${c.id}`} className="truncate hover:underline">
                        {c.propertyTitle}
                      </Link>
                      <span className="shrink-0 text-muted">
                        {c.lastPushAt
                          ? tb("ago", { ago: elapsed(c.lastPushAt, new Date(), locale) })
                          : state(c.state)}
                      </span>
                      {c.expectedRemovalDate ? (
                        <span className="text-danger" data-testid="removal-scheduled">
                          {t("removalScheduled", { date: day(c.expectedRemovalDate, locale) })}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="mt-1">
                {key === "direct" ? (
                  <LinkButton href="/booking-engine" size="sm">
                    {directProps.size ? tb("bookingSite") : tb("turnOn")}
                  </LinkButton>
                ) : mine.length > 0 ? (
                  <LinkButton
                    href={
                      missing[0]?.connectionId
                        ? `/channels/${missing[0].connectionId}`
                        : `/channels/${mine[0]!.id}`
                    }
                    size="sm"
                  >
                    {missing.length ? tb("assignRooms") : tb("manage")}
                  </LinkButton>
                ) : key === "airbnb" ? (
                  <AnchorButton
                    href="/api/v1/channels/oauth/airbnb/start"
                    size="sm"
                    variant="primary"
                    data-testid="connect-airbnb"
                  >
                    {tb("connect")}
                  </AnchorButton>
                ) : (
                  <LinkButton
                    href={key === "booking" ? "/channels/new" : "/channels/connect"}
                    size="sm"
                  >
                    {tb("connect")}
                  </LinkButton>
                )}
              </div>
            </Card>
          );
        })}
        <AnySite calendars={o.calendars}>
          {o.ical.length ? (
            <>
              <span>{tb("ical")}</span>
              <IcalCopy
                feeds={o.ical.map((f) => ({
                  propertyId: f.propertyId,
                  title: f.title,
                  url: `${appUrl}${f.path}`,
                }))}
                labels={{ copy: tb("icalCopy"), copied: tb("copied"), pick: tb("icalPick") }}
              />
            </>
          ) : null}
        </AnySite>
      </section>

      <Card
        title={tb("tableTitle")}
        actions={
          <Link href="/sync-health" className="text-sm font-semibold text-accent hover:underline">
            {tb("syncHealth")}
          </Link>
        }
      >
        <RoomsTable rooms={o.rooms} />
      </Card>

      {board.events.length > 0 ? (
        <Card title={t("events")}>
          <ul className="flex flex-col text-sm">
            {board.events.map((e) => (
              <li
                key={e.id}
                className="flex items-start justify-between gap-2 border-b border-default py-2 last:border-b-0"
              >
                <EventLine event={e} />
                <form action={acknowledgeEventAction}>
                  <input type="hidden" name="eventId" value={e.id} />
                  <SubmitButton size="sm" variant="ghost" pendingLabel={t("acking")}>
                    {t("ack")}
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {board.accounts.length > 0 ? (
        <Card title={t("accounts")}>
          <ul className="flex flex-col text-sm" data-testid="accounts">
            {board.accounts.map((a) => (
              <li key={a.id} className="border-b border-default py-2 last:border-b-0">
                <span className="font-medium">{a.label}</span>{" "}
                <span className="text-xs text-muted">
                  · {channelOf(a.adapterCode).name} ·{" "}
                  {t(
                    `accountStates.${["expired", "revoked"].includes(a.state) ? a.state : "active"}`,
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

/**
 * The card for every site that has no connection: its calendar, linked both ways (spec 06 §6.7a), and
 * under it the plain export, for somebody who only wants to look at a place in a calendar of their own.
 */
async function AnySite({
  calendars: { n, trouble, mayLink },
  children,
}: {
  calendars: CalendarsAtAGlance;
  children: ReactNode;
}) {
  const t = await getTranslations("channels.board");
  return (
    <Card
      className={cn(
        "flex flex-col gap-2 md:col-span-2 xl:col-span-1",
        trouble && "border-warning/60",
      )}
      data-testid="channel-any-site"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-base font-bold">
          <span className="h-2.5 w-2.5 rounded-full border-2 border-muted" aria-hidden="true" />
          {t("anySite")}
        </span>
        <Chip size="sm" color={trouble ? "warning" : n > 0 ? "success" : "default"}>
          {t(trouble ? "statusAttention" : n > 0 ? "statusConnected" : "statusNone")}
        </Chip>
      </div>
      {n > 0 ? <p className="text-sm font-medium">{t("calendarLinks", { n })}</p> : null}
      <p className="text-sm text-muted">{t("anySiteBody")}</p>
      {n > 0 || mayLink ? (
        <div className="mt-1">
          <LinkButton
            href={n > 0 ? "/channels/calendars" : "/channels/calendars/new"}
            size="sm"
            data-testid="any-site"
          >
            {t(n > 0 ? "manage" : "linkCalendar")}
          </LinkButton>
        </div>
      ) : null}
      {children ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border pt-3 text-xs text-muted">
          {children}
        </div>
      ) : null}
    </Card>
  );
}
