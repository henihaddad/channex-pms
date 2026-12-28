"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/link";
import { navIcons } from "@/app/(console)/nav-icons";
import type { NoticeItem } from "@/server/notices";
import { NoticeLine } from "./row";

/** It goes by itself: the bell keeps what it said. */
const STAYS_MS = 9_000;

/** What came in while somebody is at the page, at the top where the bell is. */
export function NoticeToast({
  items,
  onRead,
  onMore,
  onClose,
}: {
  items: NoticeItem[];
  onRead: (id: string) => void;
  onMore: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("notices");
  const [held, setHeld] = useState(false);
  const first = items[0];
  useEffect(() => {
    if (!first || held) return;
    const timer = window.setTimeout(onClose, STAYS_MS);
    return () => window.clearTimeout(timer);
  }, [first, held, onClose]);

  const inside =
    "flex min-w-0 flex-1 gap-3 rounded-xl p-2.5 text-start text-sm text-foreground hover:bg-default";
  return (
    // always there, so that what is written into it is read out (WCAG 4.1.3)
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-16 z-50 flex justify-end px-4 lg:px-8"
    >
      {first ? (
        <div
          className="pointer-events-auto flex w-full max-w-sm items-start gap-1 rounded-2xl border border-border bg-surface p-1.5 shadow-float"
          data-testid="notice-toast"
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          {items.length === 1 ? (
            <Link href={first.path} onClick={() => onRead(first.id)} className={inside}>
              <NoticeLine n={first} />
            </Link>
          ) : (
            <button type="button" onClick={onMore} className={inside}>
              <NoticeLine
                n={{ ...first, title: t("several", { n: items.length }), body: first.title }}
                lines={1}
              />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-default hover:text-foreground pointer-coarse:size-11"
          >
            {navIcons.close}
          </button>
        </div>
      ) : null}
    </div>
  );
}
