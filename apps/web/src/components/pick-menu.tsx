"use client";

import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";
import { bringIntoSight } from "@/lib/in-sight";

export interface Pickable {
  id: string;
  name: string;
  /** A second, quieter line. */
  hint?: string;
  /** Neighbours of one group stand under its name. */
  group?: string;
}

/**
 * Something to put in at the cursor: a button that opens a list, a few letters to find it, Enter.
 * One row is active (combobox pattern), so it works from the keyboard alone.
 */
export function PickMenu({
  items,
  label,
  search,
  none,
  shortcut,
  open,
  onOpen,
  onPick,
  onClose,
  className,
}: {
  items: readonly Pickable[];
  label: string;
  search: string;
  none: string;
  /** The key that opens it too. */
  shortcut?: ReactNode;
  open: boolean;
  onOpen: () => void;
  onPick: (id: string) => void;
  onClose: () => void;
  /** Where the list opens, seen from the nearest box with a position. */
  className?: string;
}) {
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
  const wanted = q.trim().toLocaleLowerCase();
  const shown = items.filter((i) =>
    `${i.name} ${i.hint ?? ""} ${i.group ?? ""}`.toLocaleLowerCase().includes(wanted),
  );
  const active = Math.min(at, Math.max(0, shown.length - 1));
  const goTo = (n: number) => {
    setAt(n);
    document.getElementById(`${list}-${n}`)?.scrollIntoView({ block: "nearest" });
  };
  const pick = (i: Pickable | undefined) => {
    if (!i) return;
    setQ("");
    setAt(0);
    onPick(i.id);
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
        {label}
        {shortcut ? (
          <kbd className="hidden rounded bg-default px-1 font-sans text-[10px] lg:inline">
            {shortcut}
          </kbd>
        ) : null}
      </button>
      {open ? (
        <div
          ref={panel}
          className={cn(
            "absolute z-30 flex w-[min(22rem,100%)] flex-col gap-1.5 rounded-2xl border border-border bg-surface p-2 shadow-float",
            className,
          )}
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
                goTo(shown.length ? (active + step + shown.length) % shown.length : 0);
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
            aria-label={search}
            placeholder={search}
            className="h-9 rounded-xl border border-border-control bg-surface px-3 text-sm outline-none focus-visible:outline-2 focus-visible:outline-accent"
          />
          <div
            id={list}
            role="listbox"
            aria-label={label}
            className="scrollbar flex max-h-60 flex-col overflow-y-auto"
          >
            {shown.map((i, n) => (
              <Fragment key={i.id}>
                {i.group && i.group !== shown[n - 1]?.group ? (
                  <div
                    role="presentation"
                    className="px-3 pt-2.5 pb-1 text-xs font-semibold text-muted first:pt-1"
                  >
                    {i.group}
                  </div>
                ) : null}
                <button
                  type="button"
                  // the keys stay in the field above; the row is for a pointer
                  tabIndex={-1}
                  id={`${list}-${n}`}
                  role="option"
                  aria-selected={n === active}
                  onPointerMove={() => setAt(n)}
                  onClick={() => pick(i)}
                  className={cn(
                    "cursor-pointer rounded-xl px-3 py-2 text-start text-sm",
                    n === active && "bg-selected",
                  )}
                  data-testid="insert-item"
                  data-item={i.id}
                >
                  <span className={i.hint === undefined ? undefined : "font-semibold"}>
                    {i.name}
                  </span>
                  {i.hint === undefined ? null : (
                    <span dir="auto" className="block truncate text-xs text-muted">
                      {i.hint}
                    </span>
                  )}
                </button>
              </Fragment>
            ))}
          </div>
          {shown.length === 0 ? <p className="px-3 py-2 text-sm text-muted">{none}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
