"use client";

import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useChanges } from "@/components/changes";
import Link from "@/components/link";
import { Button, Card, Input, KeptForm, cn } from "@/components/ui";
import {
  askAgainAction,
  joinGuestsAction,
  keepApartAction,
  searchGuestsAction,
  undoJoinAction,
} from "./guests.actions";

/** One of two guests who may be the same person, in words the page has put together. */
export interface Side {
  id: string;
  name: string;
  line: string;
}
export interface Pair {
  /** Who stands for both, when they are the same. */
  one: Side;
  other: Side;
  /** "Same email address". */
  by: string;
}

/** What somebody says about two guests, with the way back; `meanwhile` takes the question away. */
function useTwo() {
  const t = useTranslations("guests.same");
  const { busy, change } = useChanges();
  const join = (one: Side, other: Side, meanwhile: () => void) => {
    let rows: string[] = [];
    change(
      async () => {
        rows = await joinGuestsAction({ one: one.id, other: other.id });
      },
      t("joined", { name: other.name }),
      { meanwhile, back: () => undoJoinAction({ guestId: one.id, rows }) },
    );
  };
  const apart = (one: Side, other: Side, meanwhile: () => void) => {
    const two = { one: one.id, other: other.id };
    change(() => keepApartAction(two), t("apart"), { meanwhile, back: () => askAgainAction(two) });
  };
  return { busy, join, apart };
}

/**
 * Guests who may be one person, pair by pair (spec 08 GST-2). On the page of one of them only the
 * other is shown, and nothing at all once there is no question left.
 */
export function SameGuests({
  pairs,
  title,
  both = false,
  empty = null,
  className,
}: {
  pairs: readonly Pair[];
  title?: string;
  /** Show the two side by side. */
  both?: boolean;
  /** Instead of the list, when nobody is left in it. */
  empty?: ReactNode;
  className?: string;
}) {
  const t = useTranslations("guests.same");
  const { busy, join, apart } = useTwo();
  const [left, settle] = useOptimistic(pairs, (list, done: Pair) => list.filter((p) => p !== done));
  if (left.length === 0) return empty;
  return (
    <Card title={title} className={cn(className)} data-testid="same-guests">
      <ul className="flex flex-col divide-y divide-border/70">
        {left.map((p) => (
          <li
            key={`${p.one.id} ${p.other.id}`}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3 first:pt-0 last:pb-0"
            data-pair={p.other.id}
          >
            <div className="min-w-0 flex-[1_1_14rem]">
              <p className="mb-1 text-xs font-semibold text-muted">{p.by}</p>
              <div className={both ? "grid gap-x-6 gap-y-2 sm:grid-cols-2" : undefined}>
                {both ? <GuestSide g={p.one} /> : null}
                <GuestSide g={p.other} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => join(p.one, p.other, () => settle(p))}
                data-testid="say-same"
              >
                {t("same")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => apart(p.one, p.other, () => settle(p))}
                data-testid="say-different"
              >
                {t("different")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function GuestSide({ g }: { g: Side }) {
  return (
    <div className="min-w-0 text-sm">
      <Link href={`/reservations/guests/${g.id}`} className="font-semibold hover:underline">
        <bdi>{g.name}</bdi>
      </Link>
      <span className="block text-xs text-muted">{g.line}</span>
    </div>
  );
}

/** Join them by hand with somebody the rules did not think of, found by what one remembers. */
export function FindSame({ me }: { me: Side }) {
  const t = useTranslations("guests");
  const { busy, join } = useTwo();
  const [found, setFound] = useState<Side[] | null>(null);
  const [looking, look] = useTransition();
  return (
    <details data-testid="find-same">
      <summary className="cursor-pointer font-semibold text-accent">{t("same.find")}</summary>
      <p className="mt-2 text-xs text-muted">{t("same.findHint")}</p>
      <KeptForm
        role="search"
        className="mt-2 flex gap-2"
        action={(fd) =>
          look(async () => {
            const guests = await searchGuestsAction(String(fd.get("q") ?? ""));
            look(() => setFound(guests.filter((g) => g.id !== me.id)));
          })
        }
      >
        <Input
          name="q"
          type="search"
          required
          aria-label={t("search")}
          placeholder={t("search")}
          className="min-w-0 flex-1"
        />
        <Button type="submit" variant="secondary" disabled={looking}>
          {looking ? t("same.finding") : t("searchGo")}
        </Button>
      </KeptForm>
      <div aria-live="polite">
        {found?.length === 0 ? <p className="mt-3 text-muted">{t("none.title")}</p> : null}
        {found && found.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-3" data-testid="found-guests">
            {found.map((g) => (
              <li
                key={g.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
              >
                <GuestSide g={g} />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => join(me, g, () => setFound(null))}
                  data-testid="say-same"
                >
                  {t("same.same")}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
