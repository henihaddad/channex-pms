"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { navIcons } from "@/app/(console)/nav-icons";
import { cn } from "@/components/ui";
import { elapsed } from "@/lib/format";
import type { NoticeItem } from "@/server/notices";
import { useNotices, type Notices } from "./center";
import { DeviceOffer } from "./device-card";
import { NoticeLine } from "./row";

/**
 * The bell: how much is new, and behind it everything somebody was told, the latest first. Opening
 * it is having seen it; a line stays bold until it was opened or marked as read.
 */
export function NoticeBell({
  settings,
  own = false,
}: {
  /** Where this person chooses what reaches them; none while that page cannot be opened. */
  settings: string | null;
  /** The page of somebody who is told of their own work only. */
  own?: boolean;
}) {
  const t = useTranslations("notices");
  const notices = useNotices();
  const box = useRef<HTMLDetailsElement>(null);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const whenAsked = notices?.whenAsked;
  useEffect(
    () =>
      whenAsked?.(() => {
        // a phone's header and the wide one each hold a bell: the one in sight opens
        if (box.current?.offsetParent) box.current.open = true;
      }),
    [whenAsked],
  );
  if (!notices) return null;
  const { unseen, load } = notices;
  const close = () => {
    if (box.current) box.current.open = false;
  };
  return (
    <details
      ref={box}
      className="relative shrink-0"
      data-testid="bell"
      data-unseen={unseen}
      onToggle={(e) => {
        const open = e.currentTarget.open;
        setOpenedAt(open ? Date.now() : null);
        if (open) void load();
      }}
    >
      <summary
        aria-label={unseen > 0 ? t("bell", { n: unseen }) : t("title")}
        className="relative grid h-9.5 w-9.5 cursor-pointer list-none place-items-center rounded-full border border-border text-foreground transition-colors hover:bg-default [&::-webkit-details-marker]:hidden"
      >
        {navIcons.bell}
        {unseen > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -top-1 -end-1 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-badge px-1.25 text-[11px] font-bold text-badge-foreground tabular-nums"
          >
            {unseen > 99 ? "99+" : unseen}
          </span>
        ) : null}
      </summary>
      {openedAt === null ? null : (
        <div
          className="absolute end-0 top-full z-40 mt-1.5 flex max-h-[calc(100dvh-9rem)] w-[min(25rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-float lg:max-h-[min(40rem,calc(100dvh-6rem))]"
          data-testid="notices"
        >
          <div className="flex items-center gap-1 border-b border-border py-1.5 ps-4 pe-1.5">
            <h2 className="min-w-0 flex-1 truncate font-display text-base font-bold">
              {t("title")}
            </h2>
            {notices.items?.some((n) => !n.read && !n.done) ? (
              <button
                type="button"
                onClick={notices.readAll}
                className="rounded-full px-2.5 py-1.5 text-[13px] font-semibold text-accent hover:bg-default pointer-coarse:min-h-11"
              >
                {t("readAll")}
              </button>
            ) : null}
            {settings ? (
              <Link
                href={settings}
                onClick={close}
                aria-label={t("settings")}
                title={t("settings")}
                className="grid size-9 place-items-center rounded-full text-muted hover:bg-default hover:text-foreground pointer-coarse:size-11"
              >
                {navIcons.settings}
              </Link>
            ) : null}
          </div>
          <div className="scrollbar overflow-y-auto overscroll-contain p-1.5">
            <DeviceOffer own={own} className="mb-1.5" />
            <NoticeList notices={notices} now={openedAt} own={own} onOpen={close} />
          </div>
        </div>
      )}
    </details>
  );
}

function NoticeList({
  notices,
  now,
  own,
  onOpen,
}: {
  notices: Notices;
  now: number;
  own: boolean;
  onOpen: () => void;
}) {
  const t = useTranslations("notices");
  const { items, more, failed, load, older, read } = notices;
  const [asking, setAsking] = useState(false);
  const trouble = failed ? (
    <p className="flex flex-wrap items-center gap-x-2 px-2.5 py-3 text-sm text-danger" role="alert">
      {t("failed")}
      <button type="button" onClick={() => void load()} className="font-semibold underline">
        {t("again")}
      </button>
    </p>
  ) : null;
  if (items === null)
    return trouble ?? <p className="px-2.5 py-6 text-center text-sm text-muted">{t("loading")}</p>;
  if (items.length === 0)
    return (
      trouble ?? (
        <div className="px-6 py-8 text-center" data-testid="notices-empty">
          <span
            aria-hidden="true"
            className="mx-auto grid size-11 place-items-center rounded-full bg-default text-muted"
          >
            {navIcons.bell}
          </span>
          <p className="mt-3 font-semibold">{t("empty")}</p>
          <p className="mt-1 text-sm text-muted">{t(own ? "emptyOwn" : "emptyOffice")}</p>
        </div>
      )
    );
  const fresh = items.filter((n) => n.isNew);
  const earlier = items.filter((n) => !n.isNew);
  const part = (rows: NoticeItem[]) => (
    <ul className="flex flex-col">
      {rows.map((n) => (
        <Row
          key={n.id}
          n={n}
          now={now}
          onOpen={() => {
            read(n.id);
            onOpen();
          }}
        />
      ))}
    </ul>
  );
  return (
    <>
      {trouble}
      {fresh.length > 0 ? (
        <section aria-labelledby="notices-new">
          <h3 id="notices-new" className="px-2.5 pt-1.5 pb-1 text-xs font-semibold text-muted">
            {t("new")}
          </h3>
          {part(fresh)}
        </section>
      ) : null}
      {earlier.length > 0 ? (
        <section aria-labelledby="notices-earlier">
          <h3
            id="notices-earlier"
            className={cn(
              "px-2.5 pt-2.5 pb-1 text-xs font-semibold text-muted",
              fresh.length === 0 && "sr-only",
            )}
          >
            {t("earlier")}
          </h3>
          {part(earlier)}
        </section>
      ) : null}
      {more ? (
        <button
          type="button"
          disabled={asking}
          onClick={() => {
            setAsking(true);
            void older().finally(() => setAsking(false));
          }}
          className="my-1 w-full rounded-lg px-3 py-2.5 text-sm font-semibold text-accent hover:bg-default disabled:opacity-60"
        >
          {asking ? t("loading") : t("older")}
        </button>
      ) : null}
    </>
  );
}

function Row({ n, now, onOpen }: { n: NoticeItem; now: number; onOpen: () => void }) {
  const t = useTranslations("notices");
  const locale = useLocale();
  return (
    <li>
      <Link
        href={n.path}
        onClick={onOpen}
        className="flex gap-3 rounded-lg px-2.5 py-2.5 text-sm text-foreground hover:bg-default"
        data-testid="notice"
        data-topic={n.topic}
        data-read={n.read ? "1" : "0"}
      >
        <NoticeLine
          n={n}
          aside={
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
              {n.done ? <span className="font-medium">{t("done")}</span> : null}
              <time dateTime={n.at}>{elapsed(n.at, new Date(now), locale)}</time>
              {n.read || n.done ? null : (
                <span className="size-2 rounded-full bg-accent">
                  <span className="sr-only">{t("unread")}</span>
                </span>
              )}
            </span>
          }
        />
      </Link>
    </li>
  );
}
