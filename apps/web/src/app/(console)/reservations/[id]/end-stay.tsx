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

/** Telling the channel that sold the stay in the same go (spec 05 BK-13). */
export interface TellWords {
  /** Ticked to begin with: nobody waits for the guest any more. */
  on: boolean;
  box: string;
  /** What it does, and what happens when it is left out. */
  yes: string[];
  no: string[];
  /**
   * What the fee comes to there, with what other rooms of the booking are charged already. Null
   * where the channel collects: its own fee can be waived.
   */
  fee: { some: string; none: string; alreadyMinor: number } | null;
  waive: { label: string; hint: string } | null;
  /** The button of the dialog, once the box is ticked. */
  confirm: string;
}

type EndingAction = (prev: StayAnswer, fd: FormData) => Promise<StayAnswer>;

/** Runs the action, and says aloud what it did before the button that did it is gone. */
const useSaidAloud = (action: EndingAction, done: string) =>
  useActionState(async (prev: StayAnswer, fd: FormData) => {
    const a = await action(prev, fd);
    if (a.ok) announce([done, a.said].filter(Boolean).join(" "));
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

const tick = "mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent";

/** One box to tick, and what it does under it. */
function Box({
  name,
  label,
  hint,
  checked,
  onChange,
  testId,
}: {
  name: string;
  label: string;
  hint: string;
  checked?: boolean;
  onChange?: (on: boolean) => void;
  testId: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <input
        id={id}
        type="checkbox"
        name={name}
        {...(onChange
          ? { checked: checked ?? false, onChange: (e) => onChange(e.currentTarget.checked) }
          : {})}
        aria-describedby={`${id}-hint`}
        className={tick}
        data-testid={testId}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-semibold text-foreground">
          {label}
        </label>
        <p id={`${id}-hint`} aria-live="polite" data-testid={`${testId}-hint`}>
          {hint}
        </p>
      </div>
    </div>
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
  tell = null,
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
  /** Null when the channel cannot be told, or not now. */
  tell?: TellWords | null;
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
  // what a person typed and ticked stands; the rest follows the stay, which changes under an open page
  const [typedFee, setTypedFee] = useState<string | null>(null);
  const [ticked, setTicked] = useState<boolean | null>(null);
  const fee = typedFee ?? (ending ? priceInput(ending.feeMinor, money.currency, locale) : "");
  const tells = tell !== null && (ticked ?? tell.on);
  const cash = (minor: number) => exactMoney(minor, money.currency, locale);
  const commission = (say: { some: string; none: string }, feeMinor: number) =>
    feeMinor > 0 ? say.some.replace("{amount}", cash(feeMinor)) : say.none;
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
                  onChange={(e) => setTypedFee(e.currentTarget.value)}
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
            {tell ? (
              <div className="flex flex-col gap-3 rounded-control border border-border p-3">
                <Box
                  name="tell"
                  label={tell.box}
                  hint={[
                    ...(tells ? tell.yes : tell.no),
                    ...(tells && tell.fee && typed !== null && !bad
                      ? [commission(tell.fee, typed + tell.fee.alreadyMinor)]
                      : []),
                  ].join(" ")}
                  checked={tells}
                  onChange={setTicked}
                  testId={`${testId}-tell`}
                />
                {tells && tell.waive ? (
                  <Box name="waive" {...tell.waive} testId={`${testId}-waive`} />
                ) : null}
              </div>
            ) : null}
          </div>
        }
        confirmLabel={tells ? tell.confirm : words.confirm}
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

export interface AskFirstWords {
  title: string;
  trigger: ReactNode;
  /** Something stands in the way by now: said before everything else. */
  warning?: string | null;
  /** What it does, a sentence each. */
  effects: string[];
  /** Said last: where that leaves the bill. */
  note?: string | null;
  confirm: string;
  keep: string;
  pending: string;
  /** Said aloud when it is done; what the server answers is added to it. */
  done: string;
  waive?: { label: string; hint: string } | null;
}

/**
 * A button that says what it does before it does it: expecting a guest after all who was given up
 * on (spec 08 §8.10), and telling a channel something it cannot forget (spec 05 BK-13).
 */
export function AskFirst({
  action,
  hidden,
  words,
  variant = "secondary",
  confirmVariant = "primary",
  size,
  className,
  testId,
  label,
}: {
  action: EndingAction;
  hidden: Record<string, string>;
  words: AskFirstWords;
  variant?: "secondary" | "ghost" | "danger";
  confirmVariant?: "primary" | "danger";
  size: "sm" | "md";
  className?: string;
  testId: string;
  label?: string;
}) {
  const [answer, run] = useSaidAloud(action, words.done);
  return (
    <KeptForm action={run}>
      <HiddenFields values={hidden} />
      <ConfirmSubmit
        variant={variant}
        confirmVariant={confirmVariant}
        size={size}
        {...(className ? { className } : {})}
        title={words.title}
        body={
          <div className="flex flex-col gap-3" data-testid={`${testId}-effect`}>
            {words.warning ? (
              <Alert tone="warning" live={false}>
                {words.warning}
              </Alert>
            ) : null}
            <Does effects={words.effects} />
            {words.waive ? <Box name="waive" {...words.waive} testId={`${testId}-waive`} /> : null}
            {words.note ? <p className="text-foreground">{words.note}</p> : null}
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
