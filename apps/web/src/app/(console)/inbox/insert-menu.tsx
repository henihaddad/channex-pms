"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/components/ui";
import { bringIntoSight } from "@/lib/in-sight";
import type { ReplyInsert } from "@/server/replies";

const GUIDE = new Set([
  "wifi",
  "arrival",
  "parking",
  "house_rules",
  "amenities",
  "local_tips",
  "departure",
  "emergency",
  "heating",
]);

/**
 * The guide at the cursor: press "/" on an empty line, or the button, type a few letters, Enter.
 * A list with one active row (combobox pattern), so it works from the keyboard alone.
 */
export function InsertMenu({
  items,
  open,
  onOpen,
  onPick,
  onClose,
}: {
  items: readonly ReplyInsert[];
  open: boolean;
  onOpen: () => void;
  onPick: (text: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("replies");
  const tg = useTranslations("guides.sections");
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    bringIntoSight(panel.current);
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, onClose]);
  const name = (i: ReplyInsert): string =>
    GUIDE.has(i.kind) ? tg(i.kind) : t(`sentences.${i.kind}`);
  const wanted = q.trim().toLowerCase();
  const shown = items.filter((i) => `${name(i)} ${i.text}`.toLowerCase().includes(wanted));
  const active = Math.min(at, Math.max(0, shown.length - 1));
  const pick = (i: ReplyInsert | undefined) => {
    if (!i) return;
    setQ("");
    setAt(0);
    onPick(i.text);
  };
  return (
    <div ref={box}>
      <button
        type="button"
        onClick={open ? onClose : onOpen}
        aria-expanded={open}
        aria-haspopup="listbox"
        data-testid="insert-open"
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border-control px-2.5 text-xs font-semibold text-muted hover:text-foreground pointer-coarse:min-h-11"
      >
        {t("insert.open")}
        <kbd className="hidden rounded bg-default px-1 font-sans text-[10px] lg:inline">/</kbd>
      </button>
      {open ? (
        <div
          ref={panel}
          className="absolute end-0 bottom-full z-30 mb-1.5 flex w-[min(22rem,100%)] flex-col gap-1.5 rounded-2xl border border-border bg-surface p-2 shadow-float"
          data-testid="insert-menu"
        >
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setAt(shown.length ? (active + step + shown.length) % shown.length : 0);
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(shown[active]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls={list}
            aria-activedescendant={shown[active] ? `${list}-${active}` : undefined}
            aria-label={t("insert.search")}
            placeholder={t("insert.search")}
            className="h-9 rounded-xl border border-border-control bg-surface px-3 text-sm outline-none focus-visible:outline-2 focus-visible:outline-accent"
          />
          <ul
            id={list}
            role="listbox"
            aria-label={t("insert.open")}
            className="flex max-h-60 flex-col overflow-y-auto"
          >
            {shown.map((i, n) => (
              <li
                key={i.id}
                id={`${list}-${n}`}
                role="option"
                aria-selected={n === active}
                onPointerMove={() => setAt(n)}
                onClick={() => pick(i)}
                className={cn(
                  "cursor-pointer rounded-xl px-3 py-2 text-sm",
                  n === active && "bg-selected",
                )}
              >
                <span className="font-semibold">{name(i)}</span>
                <span dir="auto" className="block truncate text-xs text-muted">
                  {i.text.replace(/\n+/g, " · ")}
                </span>
              </li>
            ))}
            {shown.length === 0 ? (
              <li className="px-3 py-2 text-sm text-muted">{t("insert.none")}</li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
