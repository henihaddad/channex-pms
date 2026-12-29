"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Button,
  Description,
  FieldError,
  Input,
  Label,
  Select,
  cn,
  useToast,
} from "@/components/ui";
import { priceInput } from "@/components/calendar-price";
import { HANDED_OVER } from "@/lib/deposit-words";
import { exactMoney } from "@/lib/format";
import { usePasswordAgain, type PasswordNeeded } from "@/components/password-again";
import type { BookingMoney } from "@/server/booking-money";
import type { MoneyDone } from "../money.actions";

/**
 * What the money of a reservation is drawn and changed with, the same for its payments and for its
 * damage deposit: a line of the list, the dialog's form, an amount, a link to copy.
 */

/** What a form about this reservation's money needs around it. */
export interface MoneyHands {
  currency: string;
  /** The booking and its place, which every action wants to know, and whatever comes with them. */
  form: (extra?: Record<string, string>) => FormData;
  /** Sends it, asking for the password first where money moves. */
  withPassword: <R extends PasswordNeeded>(send: () => Promise<R>) => Promise<R>;
  onClose: () => void;
}

/** Somebody here can write to this guest about money, by mail or in their conversation. */
export const canWrite = (
  reach: BookingMoney["reach"],
): reach is Exclude<typeof reach, "no_address" | "airbnb"> =>
  reach === "mail" || reach === "conversation";

/** One for the whole card: its password question, its messages, and what is sent with every form. */
export function useMoneyHands(at: { bookingId: string; propertyId: string; currency: string }) {
  const t = useTranslations("reservations.pay");
  const locale = useLocale();
  const [toast, show] = useToast();
  const [password, withPassword] = usePasswordAgain();
  const [pending, start] = useTransition();
  const form = (extra: Record<string, string> = {}): FormData => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({
      bookingId: at.bookingId,
      propertyId: at.propertyId,
      ...extra,
    }))
      fd.set(k, v);
    return fd;
  };
  const failed = () => show({ text: t("failed"), error: true });
  return {
    amount: (minor: number) => exactMoney(minor, at.currency, locale),
    form,
    withPassword,
    show,
    failed,
    pending,
    start,
    /** Do it at once, without a dialog, and say what came of it. */
    press: (send: () => Promise<MoneyDone | void>, done: string) =>
      start(async () => {
        const r = await send().catch(() => ({ ok: false as const, error: t("failed") }));
        show(r && !r.ok ? { text: r.error, error: true } : { text: done });
      }),
    /** Copies the address of a payment page; `other` shows it where a browser lets nobody copy. */
    copy: (link: () => Promise<{ url: string }>, other: (url: string) => void) =>
      start(async () => {
        const r = await link().catch(() => null);
        if (!r) return failed();
        try {
          await navigator.clipboard.writeText(r.url);
          show({ text: t("copied") });
        } catch {
          other(r.url);
        }
      }),
    /** Goes once into the card. */
    around: (
      <>
        {password}
        {toast}
      </>
    ),
  };
}

/** Under a line of the list, which begins behind its dot. */
export const Actions = ({ children, dotted = true }: { children: ReactNode; dotted?: boolean }) => (
  <div className={cn("flex flex-wrap gap-1.5", dotted && "ps-5")}>{children}</div>
);

export function Row({
  dot,
  title,
  sub,
  amount,
  struck = false,
}: {
  dot: "in" | "held" | "back" | "open" | "late";
  title: ReactNode;
  sub: ReactNode;
  amount: string;
  struck?: boolean;
}) {
  return (
    <div className="flex items-baseline gap-2.5">
      <span
        aria-hidden="true"
        className={cn(
          "size-2.5 shrink-0 translate-y-px rounded-full",
          {
            in: "bg-success",
            held: "border-2 border-accent",
            back: "bg-muted/50",
            open: "border-2 border-border-control",
            late: "border-2 border-danger",
          }[dot],
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          <bdi>{title}</bdi>
        </p>
        <p className="text-xs text-muted">{sub}</p>
      </div>
      <bdi dir="ltr" className={cn("font-semibold tabular-nums", struck && "text-muted")}>
        {amount}
      </bdi>
    </div>
  );
}

/** A dialog's form: what was typed stays when the answer is an error, which is said under it. */
export function MoneyForm({
  p,
  action,
  extra,
  submit,
  tone = "primary",
  onOk,
  children,
}: {
  p: MoneyHands;
  action: (fd: FormData) => Promise<MoneyDone>;
  extra?: Record<string, string>;
  submit: string;
  tone?: "primary" | "danger";
  onOk: (r: Extract<MoneyDone, { ok: true }>) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("reservations.pay");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    for (const [k, v] of p.form(extra)) fd.set(k, v);
    setError(null);
    start(async () => {
      const r = await p
        .withPassword(() => action(fd))
        .catch(() => ({ ok: false as const, error: t("failed") }));
      if (r.ok) onOk(r);
      else setError(r.error);
    });
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-4">
      {children}
      <FieldError>{error}</FieldError>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={p.onClose}>
          {t("close")}
        </Button>
        <Button
          type="submit"
          disabled={pending}
          aria-busy={pending || undefined}
          data-testid="money-submit"
          className={cn(tone === "danger" && "bg-danger hover:bg-danger/90")}
        >
          {pending ? t("working") : submit}
        </Button>
      </div>
    </form>
  );
}

export function AmountField({
  p,
  minor,
  max,
  others = [],
  label,
  onType,
}: {
  p: MoneyHands;
  /** What the field starts with; empty when there is nothing to suggest. */
  minor: number;
  max?: number;
  /** What is typed, for a dialog that says what will come of it. */
  onType?: (value: string) => void;
  /** "What the damage costs"; "Amount" without it. */
  label?: string;
  /** Other amounts it is likely to be, one press each. */
  others?: ReadonlyArray<{ label: string; minor: number }>;
}) {
  const t = useTranslations("reservations.pay");
  const locale = useLocale();
  const id = useId();
  const { currency } = p;
  const typed = (x: number) => (x > 0 ? priceInput(x, currency, locale) : "");
  const [value, setValue] = useState(typed(minor));
  const type = (next: string) => {
    setValue(next);
    onType?.(next);
  };
  const offered = others.filter((o) => typed(o.minor) !== value);
  // the most it can be is said once: as an amount to press, or under the field
  const most = max === undefined || offered.some((o) => o.minor === max) ? null : max;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label ?? t("amountIn", { currency })}</Label>
      <Input
        id={id}
        name="amount"
        required
        inputMode="decimal"
        autoComplete="off"
        dir="ltr"
        value={value}
        onChange={(e) => type(e.target.value)}
        aria-describedby={most === null ? undefined : `${id}-max`}
        data-testid="money-amount"
        className="w-40 text-start"
      />
      {offered.map((o) => (
        <button
          key={o.label}
          type="button"
          data-testid="other-amount"
          onClick={() => type(typed(o.minor))}
          className="w-fit text-xs font-semibold text-accent hover:underline pointer-coarse:min-h-11"
        >
          {o.label}
        </button>
      ))}
      {most === null ? null : (
        <Description id={`${id}-max`}>
          {t("atMost", { amount: exactMoney(most, currency, locale) })}
        </Description>
      )}
    </div>
  );
}

export function Line({
  name,
  label,
  hint,
  required,
  defaultValue,
}: {
  name: string;
  label: string;
  hint?: string;
  required?: boolean;
  defaultValue?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        required={required}
        maxLength={200}
        defaultValue={defaultValue}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint ? <Description id={`${id}-hint`}>{hint}</Description> : null}
    </div>
  );
}

/** How money goes from hand to hand, past the card processor. */
export function HandedOver({
  label,
  defaultValue = "cash",
}: {
  label?: string;
  defaultValue?: (typeof HANDED_OVER)[number];
}) {
  const t = useTranslations("reservations");
  return (
    <Select name="method" label={label ?? t("folio.method")} defaultValue={defaultValue}>
      {HANDED_OVER.map((x) => (
        <option key={x} value={x}>
          {x === "card" ? t("pay.cardByHand") : t(`folio.methods.${x}`)}
        </option>
      ))}
    </Select>
  );
}

/** The address of the payment page, to paste in any message. */
export function LinkBox({ url, onClose }: { url: string; onClose: () => void }) {
  const t = useTranslations("reservations.pay");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <Input
        readOnly
        value={url}
        dir="ltr"
        aria-label={t("linkTitle")}
        data-testid="payment-url"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>
          {t("close")}
        </Button>
        <Button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(url).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? t("copied") : t("copyLink")}
        </Button>
      </div>
    </div>
  );
}
