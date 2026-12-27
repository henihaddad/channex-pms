"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { MoneyAnswer } from "@/server/guest-money";
import { Alert, KeptForm, LinkButton } from "@/components/ui";

/** What the pages where money leaves have in common (spec 08 §8.9). */

/** One way to go, with what it means under it. */
export function Way({
  name,
  value,
  checked,
  onChoose,
  title,
  hint,
  children,
  testId,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChoose: () => void;
  title: string;
  hint?: string;
  /** What this way asks for, shown while it is the chosen one. */
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="rounded-card border border-border has-[:checked]:border-accent has-[:checked]:bg-selected">
      <label className="flex cursor-pointer items-start gap-3 px-4 py-3.5 has-[:focus-visible]:rounded-card has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:focus-visible]:ring-offset-2">
        <input
          type="radio"
          name={name}
          value={value}
          checked={checked}
          onChange={onChoose}
          className="mt-1 size-4 shrink-0 accent-accent"
          data-testid={testId}
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <strong className="text-sm font-semibold">{title}</strong>
          {hint ? <span className="text-xs text-muted">{hint}</span> : null}
        </span>
      </label>
      {checked && children ? <div className="flex flex-col gap-4 px-4 pb-4">{children}</div> : null}
    </div>
  );
}

/** What pressing the button does, said again with every key. */
export function Effects({ lines, testId }: { lines: readonly string[]; testId: string }) {
  return (
    <div
      aria-live="polite"
      data-testid={testId}
      className="flex flex-col gap-1.5 rounded-control bg-surface-secondary px-4 py-3 text-sm empty:hidden"
    >
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );
}

/**
 * The form until it is done; then what happened, and the way back. The page under it is read again
 * after every try and may have nothing left to do: what was just said must outlive that.
 */
export function MoneyOutForm({
  action,
  stay,
  nothing,
  children,
}: {
  action: (prev: MoneyAnswer, fd: FormData) => Promise<MoneyAnswer>;
  stay: { bookingId: string; propertyId: string };
  /** Why there is nothing to do here; null when there is. */
  nothing: string | null;
  children: ReactNode;
}) {
  const t = useTranslations("reservations.money.give");
  const [answer, run] = useActionState(action, {});
  const said = useRef<HTMLDivElement>(null);
  const over = Boolean(answer.ok) || nothing !== null;
  useEffect(() => {
    if (answer.ok || answer.error) said.current?.focus();
  }, [answer]);
  if (over)
    return (
      <div className="flex flex-col items-start gap-4">
        <Alert
          ref={said}
          tabIndex={-1}
          tone={answer.ok ? "success" : answer.error ? "error" : "info"}
          live={Boolean(answer.ok ?? answer.error)}
          className="w-full"
          data-testid="money-out-done"
        >
          {answer.ok ?? answer.error ?? nothing}
        </Alert>
        <LinkButton href={`/reservations/${stay.bookingId}#money`} variant="primary">
          {t("home")}
        </LinkButton>
      </div>
    );
  return (
    <KeptForm action={run} password className="flex flex-col gap-5" noValidate>
      <input type="hidden" name="bookingId" value={stay.bookingId} />
      <input type="hidden" name="propertyId" value={stay.propertyId} />
      {children}
      {answer.error ? (
        <Alert ref={said} tabIndex={-1} data-testid="money-out-problem">
          {answer.error}
        </Alert>
      ) : null}
    </KeptForm>
  );
}
