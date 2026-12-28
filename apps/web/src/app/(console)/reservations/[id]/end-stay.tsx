"use client";

import { useActionState, useId, useState, type ReactNode } from "react";
import { parseAmount, type StayEnding } from "@pms/core";
import type { StayAnswer } from "../reservations.actions";
import { priceInput } from "@/components/calendar-price";
import { Alert, ConfirmSubmit, FieldError, Input, KeptForm, announce } from "@/components/ui";
import { exactMoney } from "@/lib/format";

/** What the dialog has to know about the stay's money to say what the fee comes to. */
export interface EndingMoney {
  currency: string;
  paidMinor: number;
  /** What the card processor can still give back by itself. */
  cardMinor: number;
}

export interface EndingWords {
  title: string;
  /** What it does, a sentence each. */
  effects: string[];
  trigger: ReactNode;
  confirm: string;
  keep: string;
  pending: string;
  done: string;
  fee: string;
  policy: string;
  free: string;
  bad: string;
  toCard: string;
  byHand: string;
  open: string;
  even: string;
  /** Said in place of the fee box when nothing can be charged here. */
  none: string;
}

type EndingAction = (prev: StayAnswer, fd: FormData) => Promise<StayAnswer>;

/** Runs the action, and says aloud what it did before the button that did it is gone. */
const useSaidAloud = (action: EndingAction, done: string) =>
  useActionState(async (prev: StayAnswer, fd: FormData) => {
    const a = await action(prev, fd);
    if (a.ok) announce(done);
    return a;
  }, {});

function Does({ effects }: { effects: string[] }) {
  if (effects.length < 2) return <p>{effects[0]}</p>;
  return (
    <ul className="flex list-disc flex-col gap-1 ps-5">
      {effects.map((effect) => (
        <li key={effect}>{effect}</li>
      ))}
    </ul>
  );
}

function HiddenFields({ values }: { values: Record<string, string> }) {
  return Object.entries(values).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

/**
 * Cancelling a stay, and a guest who never came (spec 08 §8.4, §8.10; persona: front office). The
 * dialog names the fee before anybody pays it: it starts from the property's policy, it can be
 * changed, and the sentence under it says what goes back or stays open with the fee as typed.
 */
export function EndStayForm({
  action,
  hidden,
  ending,
  money,
  words,
  locale,
  variant = "danger",
  size = "sm",
  className,
  testId,
  label,
}: {
  action: EndingAction;
  hidden: Record<string, string>;
  /** Null where a channel collects: there is no fee to charge here. */
  ending: StayEnding | null;
  money: EndingMoney;
  words: EndingWords;
  locale: string;
  variant?: "danger" | "ghost" | "secondary";
  size?: "sm" | "md";
  className?: string;
  testId: string;
  /** The trigger's name for a screen reader, with the guest in it. */
  label?: string;
}) {
  const id = useId();
  const [answer, run] = useSaidAloud(action, words.done);
  const [fee, setFee] = useState(ending ? priceInput(ending.feeMinor, money.currency, locale) : "");
  const cash = (minor: number) => exactMoney(minor, money.currency, locale);
  const typed = fee.trim() ? parseAmount(fee, money.currency) : 0;
  const bad = ending !== null && (typed === null || typed > ending.mostMinor);
  const back = ending ? money.paidMinor - ending.restMinor - (typed ?? 0) : 0;
  const card = Math.min(Math.max(0, back), money.cardMinor);
  const effects =
    back > 0
      ? [
          ...(card > 0 ? [words.toCard.replace("{amount}", cash(card))] : []),
          ...(back > card ? [words.byHand.replace("{amount}", cash(back - card))] : []),
        ]
      : [back < 0 ? words.open.replace("{amount}", cash(-back)) : words.even];
  return (
    <KeptForm action={run} className={className}>
      <HiddenFields values={hidden} />
      <ConfirmSubmit
        variant={variant}
        confirmVariant="danger"
        size={size}
        className={size === "md" ? "w-full" : "text-danger"}
        title={words.title}
        body={
          <div className="flex flex-col gap-4">
            <Does effects={words.effects} />
            {ending ? (
              <div className="flex flex-col gap-1.5 text-foreground">
                <label htmlFor={id} className="text-sm font-semibold">
                  {words.fee}
                </label>
                <Input
                  id={id}
                  name="fee"
                  inputMode="decimal"
                  autoComplete="off"
                  value={fee}
                  onChange={(e) => setFee(e.currentTarget.value)}
                  aria-invalid={bad || undefined}
                  aria-describedby={`${id}-hint ${id}-effect`}
                  className="w-40"
                  data-testid={`${testId}-fee`}
                />
                <p id={`${id}-hint`} className="text-xs text-muted">
                  {ending.feeMinor > 0
                    ? words.policy.replace("{amount}", cash(ending.feeMinor))
                    : words.free}
                </p>
                <p
                  id={`${id}-effect`}
                  aria-live="polite"
                  className={bad ? "text-sm text-danger" : "text-sm"}
                  data-testid={`${testId}-effect`}
                >
                  {bad ? words.bad : effects.join(" ")}
                </p>
              </div>
            ) : (
              <p>{words.none}</p>
            )}
          </div>
        }
        confirmLabel={words.confirm}
        cancelLabel={words.keep}
        pendingLabel={words.pending}
        blocked={bad}
        testId={testId}
        {...(label ? { "aria-label": label } : {})}
      >
        {words.trigger}
      </ConfirmSubmit>
      {answer.error ? <FieldError>{answer.error}</FieldError> : null}
    </KeptForm>
  );
}

export interface CameAfterAllWords {
  title: string;
  trigger: ReactNode;
  /** Something stands in the way by now: said before everything else. */
  warning: string | null;
  effects: string[];
  /** Where that leaves the bill. */
  money: string;
  confirm: string;
  keep: string;
  pending: string;
  done: string;
}

/** The guest was given up on and is at the door (spec 08 §8.10): expect them again, once it is clear what that does. */
export function CameAfterAllForm({
  action,
  hidden,
  words,
  size,
  testId,
  label,
}: {
  action: EndingAction;
  hidden: Record<string, string>;
  words: CameAfterAllWords;
  size: "sm" | "md";
  testId: string;
  label?: string;
}) {
  const [answer, run] = useSaidAloud(action, words.done);
  return (
    <KeptForm action={run}>
      <HiddenFields values={hidden} />
      <ConfirmSubmit
        variant="secondary"
        confirmVariant="primary"
        size={size}
        {...(size === "md" ? { className: "w-full" } : {})}
        title={words.title}
        body={
          <div className="flex flex-col gap-3" data-testid={`${testId}-effect`}>
            {words.warning ? (
              <Alert tone="warning" live={false}>
                {words.warning}
              </Alert>
            ) : null}
            <Does effects={words.effects} />
            <p className="text-foreground">{words.money}</p>
          </div>
        }
        confirmLabel={words.confirm}
        cancelLabel={words.keep}
        pendingLabel={words.pending}
        testId={testId}
        {...(label ? { "aria-label": label } : {})}
      >
        {words.trigger}
      </ConfirmSubmit>
      {answer.error ? <FieldError>{answer.error}</FieldError> : null}
    </KeptForm>
  );
}
