"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "@/components/link";
import { Alert, Button, Input, KeptForm, SubmitButton } from "@/components/ui";
import { sayWhoAction, searchGuestsAction, type SaidOfTwo } from "./guests.actions";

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

export interface SameWords {
  same: string;
  different: string;
  undo: string;
  saying: string;
}

/**
 * Two guests who may be one person (spec 08 GST-2). It holds the answer itself: a pair somebody has
 * settled is gone from the page a moment later, and the way back must not go with it.
 */
export function SameGuests({
  pairs,
  words,
  both = false,
  search,
}: {
  pairs: Pair[];
  words: SameWords;
  /** Show both of them; on the page of one guest that one is known. */
  both?: boolean;
  /** On the page of a guest: join them by hand with somebody the rules did not think of. */
  search?: { me: Side; words: SearchWords };
}) {
  const [said, say] = useActionState<SaidOfTwo, FormData>(sayWhoAction, {});
  return (
    <div className="flex flex-col gap-3 empty:hidden" data-testid="same-guests">
      {said.ok ? (
        <Alert tone="success" data-testid="same-answer">
          <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {said.ok}
            {said.undo ? (
              <form action={say}>
                <input type="hidden" name="one" value={said.undo.one} />
                <input type="hidden" name="other" value={said.undo.other} />
                {said.undo.rows.map((id) => (
                  <input key={id} type="hidden" name="row" value={id} />
                ))}
                <SubmitButton
                  name="say"
                  value={said.undo.say}
                  variant="secondary"
                  size="sm"
                  testId="same-undo"
                >
                  {words.undo}
                </SubmitButton>
              </form>
            ) : null}
          </span>
        </Alert>
      ) : null}
      {said.error ? <Alert>{said.error}</Alert> : null}
      {pairs.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/70" data-testid="same-pairs">
          {pairs.map((p) => (
            <li
              key={`${p.one.id} ${p.other.id}`}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3 first:pt-0 last:pb-0"
              data-pair={p.other.id}
            >
              <div className="min-w-0 flex-[1_1_14rem]">
                <p className="mb-1 text-xs font-semibold text-muted">{p.by}</p>
                <div className={both ? "grid gap-x-6 gap-y-2 sm:grid-cols-2" : undefined}>
                  {(both ? [p.one, p.other] : [p.other]).map((g) => (
                    <GuestSide key={g.id} g={g} />
                  ))}
                </div>
              </div>
              <Choice one={p.one.id} other={p.other.id} say={say} words={words} different />
            </li>
          ))}
        </ul>
      ) : null}
      {search ? (
        <FindSame
          {...search}
          say={say}
          same={words}
          joined={said.ok ? said.undo?.other : undefined}
        />
      ) : null}
    </div>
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

function Choice({
  one,
  other,
  say,
  words,
  different = false,
}: {
  one: string;
  other: string;
  say: (fd: FormData) => void;
  words: SameWords;
  /** Whoever was looked for by hand is either joined or left alone. */
  different?: boolean;
}) {
  return (
    <form action={say} className="flex flex-wrap gap-2">
      <input type="hidden" name="one" value={one} />
      <input type="hidden" name="other" value={other} />
      <SubmitButton
        name="say"
        value="same"
        variant="secondary"
        size="sm"
        pendingLabel={words.saying}
        testId="say-same"
      >
        {words.same}
      </SubmitButton>
      {different ? (
        <SubmitButton
          name="say"
          value="different"
          variant="ghost"
          size="sm"
          pendingLabel={words.saying}
          testId="say-different"
        >
          {words.different}
        </SubmitButton>
      ) : null}
    </form>
  );
}

export interface SearchWords {
  open: string;
  hint: string;
  label: string;
  go: string;
  going: string;
  none: string;
}

function FindSame({
  me,
  words,
  same,
  say,
  joined,
}: {
  me: Side;
  words: SearchWords;
  same: SameWords;
  say: (fd: FormData) => void;
  /** Whom somebody has just joined with them: there is nothing left to ask about that one. */
  joined: string | undefined;
}) {
  const [all, setFound] = useState<Side[] | null>(null);
  const [pending, start] = useTransition();
  const found = all?.filter((g) => g.id !== joined);
  return (
    <details className="group text-sm">
      <summary className="cursor-pointer font-semibold text-accent" data-testid="find-same">
        {words.open}
      </summary>
      <p className="mt-2 text-xs text-muted">{words.hint}</p>
      <KeptForm
        role="search"
        className="mt-2 flex gap-2"
        action={(fd) =>
          start(async () => {
            const guests = await searchGuestsAction(String(fd.get("q") ?? ""));
            start(() => setFound(guests.filter((g) => g.id !== me.id)));
          })
        }
      >
        <Input name="q" type="search" required aria-label={words.label} placeholder={words.label} />
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? words.going : words.go}
        </Button>
      </KeptForm>
      <div aria-live="polite">
        {all?.length === 0 ? <p className="mt-3 text-muted">{words.none}</p> : null}
        {found && found.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-3" data-testid="found-guests">
            {found.map((g) => (
              <li
                key={g.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
              >
                <GuestSide g={g} />
                <Choice one={me.id} other={g.id} say={say} words={same} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
