"use client";

import { useId, useState, type FocusEvent, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { Button, Input } from "@/components/ui";
import { cn } from "@/components/ui/cn";

/** Pieces of the editors that read like a sentence: price rules and payment plans. */

/** A group of fields with the one problem it can have, said once nobody is typing in it. */
export function PartBox<P extends string>({
  part,
  problem,
  onActive,
  children,
}: {
  part: P;
  problem: string | null;
  onActive: (part: P | null) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      data-part={part}
      role="group"
      aria-describedby={problem ? id : undefined}
      onFocus={() => onActive(part)}
      onBlur={(e: FocusEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onActive(null);
      }}
      className="flex flex-col gap-3.5"
    >
      {children}
      <p
        id={id}
        aria-live="polite"
        className={cn("text-xs font-medium text-danger", !problem && "hidden")}
      >
        {problem}
      </p>
    </div>
  );
}

/** A short number in a sentence: "by [12] %", "[2] nights". */
export function Amount({
  before,
  after,
  label,
  value,
  onChange,
  decimal,
  wide,
  testId,
}: {
  before?: string;
  after?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  decimal?: boolean;
  /** Room for an amount of money, not only for a count of days. */
  wide?: boolean;
  testId?: string;
}) {
  return (
    <span className="inline-flex h-10.5 items-center gap-2 text-sm">
      {before}
      <Input
        aria-label={[label, before, after].filter(Boolean).join(" ")}
        inputMode={decimal ? "decimal" : "numeric"}
        autoComplete="off"
        maxLength={wide ? 12 : 5}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn("px-2 text-center tabular-nums", wide ? "w-28" : "w-18")}
        data-testid={testId}
      />
      {after}
    </span>
  );
}

/** A tick with its words beside it. */
export const Tick = ({
  checked,
  onChange,
  children,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
  testId?: string;
}) => (
  <label className="inline-flex w-fit items-center gap-2.5 text-sm">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="size-4.5 shrink-0 accent-accent"
      data-testid={testId}
    />
    {children}
  </label>
);

/** Listings with a box each; a search once there are too many to see at a glance. */
export function ListingPicker({
  listings,
  chosen,
  onChange,
  labels,
}: {
  listings: ReadonlyArray<{ id: string; title: string }>;
  chosen: readonly string[];
  onChange: (ids: string[]) => void;
  /** `count` says how many are chosen now. */
  labels: Record<"search" | "all" | "none" | "count", string>;
}) {
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLocaleLowerCase(locale);
  const shown = listings.filter((l) => l.title.toLocaleLowerCase(locale).includes(wanted));
  const ids = new Set(chosen);
  const every = shown.length > 0 && shown.every((l) => ids.has(l.id));
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        {listings.length > 8 ? (
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={labels.search}
            placeholder={labels.search}
            className="w-56"
          />
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const next = new Set(ids);
            for (const l of shown)
              if (every) next.delete(l.id);
              else next.add(l.id);
            onChange([...next]);
          }}
        >
          {every ? labels.none : labels.all}
        </Button>
        <span className="text-xs text-muted" aria-live="polite">
          {labels.count}
        </span>
      </div>
      <ul className="grid max-h-64 gap-x-4 gap-y-1 overflow-y-auto rounded-control border border-border p-3 sm:grid-cols-2">
        {shown.map((l) => (
          <li key={l.id} className="min-w-0">
            <Tick
              checked={ids.has(l.id)}
              onChange={(on) => onChange(on ? [...chosen, l.id] : chosen.filter((x) => x !== l.id))}
            >
              <span className="truncate-name py-1">{l.title}</span>
            </Tick>
          </li>
        ))}
      </ul>
    </div>
  );
}
