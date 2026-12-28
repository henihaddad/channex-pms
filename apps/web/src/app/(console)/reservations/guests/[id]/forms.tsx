"use client";

import { useActionState, useState, useTransition } from "react";
import { Alert, announce, Button, KeptForm, SubmitButton, TextareaField } from "@/components/ui";
import type { ContactLine, GuestContactLines } from "@/server/guests";
import { barGuestAction, guestContactAction, splitGuestAction } from "../guests.actions";

/** "Do not host again", with the reason that everybody who works with bookings will read (GST-5). */
export function BarForm({
  id,
  why = "",
  words,
}: {
  id: string;
  /** The reason there is, when somebody changes it. */
  why?: string;
  words: { label: string; hint: string; go: string; going: string };
}) {
  const [answer, bar] = useActionState(
    async (prev: { ok?: string; error?: string }, fd: FormData) => {
      const said = await barGuestAction(prev, fd);
      // the panel that says so is drawn by the page, in another place
      if (said.ok) announce(said.ok);
      return said;
    },
    {},
  );
  return (
    <KeptForm action={bar} className="flex flex-col items-start gap-3" data-testid="bar-form">
      <input type="hidden" name="guestId" value={id} />
      <TextareaField
        id="bar-why"
        name="why"
        label={words.label}
        description={words.hint}
        defaultValue={why}
        rows={3}
        maxLength={1000}
        error={answer.error}
      />
      <SubmitButton variant="danger" pendingLabel={words.going} testId="bar-guest">
        {words.go}
      </SubmitButton>
    </KeptForm>
  );
}

/** Their addresses and numbers, for whoever may read them and once they ask: each look is written down. */
export function ReachGuest({
  id,
  words,
}: {
  id: string;
  words: { show: string; showing: string; none: string; lent: string };
}) {
  const [lines, setLines] = useState<GuestContactLines | null>(null);
  const [pending, start] = useTransition();
  if (!lines)
    return (
      <Button
        variant="secondary"
        size="sm"
        disabled={pending}
        data-testid="reveal-contact"
        onClick={() =>
          start(async () => {
            const said = await guestContactAction(id);
            start(() => setLines(said));
          })
        }
      >
        {pending ? words.showing : words.show}
      </Button>
    );
  const all = [
    ...lines.emails.map((l) => ({ ...l, href: `mailto:${l.value}` })),
    ...lines.phones.map((l) => ({ ...l, href: `tel:${l.value.replaceAll(/[^+\d]/g, "")}` })),
  ];
  return (
    <ul className="flex flex-col gap-1.5 text-sm" data-testid="guest-contact" aria-live="polite">
      {all.length === 0 ? <li className="text-muted">{words.none}</li> : null}
      {all.map((l) => (
        <Reach key={l.href} {...l} words={words} />
      ))}
    </ul>
  );
}

function Reach({
  value,
  lent,
  href,
  words,
}: ContactLine & { href: string; words: { lent: string } }) {
  return (
    <li className="min-w-0 wrap-anywhere">
      <a href={href} className="font-semibold text-accent hover:underline">
        <bdi>{value}</bdi>
      </a>
      {lent ? <span className="block text-xs text-muted">{words.lent}</span> : null}
    </li>
  );
}

/** Stays that were somebody else's: they leave together, with a page of their own (GST-2). */
export function SplitStays({
  id,
  stays,
  words,
}: {
  id: string;
  /** Each way they booked, and what it was. */
  stays: Array<{ row: string; name: string; line: string }>;
  words: { open: string; hint: string; go: string; going: string; notAll: string };
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [answer, split] = useActionState(splitGuestAction, {});
  const toggle = (row: string) =>
    setChosen((now) => {
      const next = new Set(now);
      if (!next.delete(row)) next.add(row);
      return next;
    });
  const all = chosen.size === stays.length;
  return (
    <details data-testid="split-guest">
      <summary className="cursor-pointer font-semibold text-accent">{words.open}</summary>
      <p className="mt-2 text-xs text-muted">{words.hint}</p>
      <form action={split} className="mt-3 flex flex-col items-start gap-3">
        <input type="hidden" name="guestId" value={id} />
        {stays.map((s) => (
          <label key={s.row} className="flex items-start gap-2.5">
            <input
              type="checkbox"
              name="row"
              value={s.row}
              checked={chosen.has(s.row)}
              onChange={() => toggle(s.row)}
              className="mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
            />
            <span className="min-w-0">
              <bdi className="font-semibold">{s.name}</bdi>
              <span className="block text-xs text-muted">{s.line}</span>
            </span>
          </label>
        ))}
        {all ? <p className="text-xs text-warning-soft-foreground">{words.notAll}</p> : null}
        {answer.error ? <Alert>{answer.error}</Alert> : null}
        <SubmitButton
          variant="secondary"
          disabled={chosen.size === 0 || all}
          pendingLabel={words.going}
          testId="split-submit"
        >
          {words.go}
        </SubmitButton>
      </form>
    </details>
  );
}
