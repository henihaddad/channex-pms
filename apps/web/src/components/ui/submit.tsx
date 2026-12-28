"use client";

import {
  startTransition,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { useFormStatus } from "react-dom";
import { buttonClasses, longLabel, type ButtonSize, type ButtonVariant } from "./button";
import { cn } from "./cn";
import { PasswordField, useIdentity, usePasswordCheck } from "./identity";

/**
 * A form that stays as it was filled in when the answer is an error. React empties a form after
 * its action whatever the answer was: the role somebody picked is back to the first one, without a
 * word, and a pasted list is gone. This one empties itself only when `done` is something new.
 *
 * `password`: the action is one the server asks a password for (spec 02 §2.6). It is asked for here,
 * over the page, and the form goes out by itself once it is right.
 */
export function KeptForm({
  action,
  done,
  password = false,
  ...rest
}: Omit<ComponentProps<"form">, "action" | "onSubmit" | "ref"> & {
  action: (fd: FormData) => void;
  done?: unknown;
  password?: boolean;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const identity = useIdentity();
  useEffect(() => {
    if (done) ref.current?.reset();
  }, [done]);
  return (
    <form
      ref={ref}
      // still a plain form until the page is awake
      action={action}
      onSubmit={(e) => {
        const { submitter } = e.nativeEvent as SubmitEvent;
        // a button with an action of its own ("Save as template") does its own thing
        if (submitter?.hasAttribute("formaction")) return;
        e.preventDefault();
        const form = e.currentTarget;
        if (password && identity.stale()) {
          void identity.ask(submitter?.textContent ?? "").then((ok) => {
            if (ok) form.requestSubmit(submitter);
          });
          return;
        }
        const fd = new FormData(form, submitter);
        startTransition(() => action(fd));
      }}
      {...rest}
    />
  );
}

/**
 * The submit button of a server-action form. While the action runs it is disabled (no double
 * submit: a guest message sent twice cannot be unsent) and says so, as `pendingLabel` or the label
 * with an ellipsis (Nielsen #1, "Saving…").
 */
export function SubmitButton({
  children,
  pendingLabel,
  variant = "primary",
  size = "md",
  className,
  fullWidth,
  disabled,
  name,
  value,
  formAction,
  testId,
  "aria-label": ariaLabel,
}: {
  children: ReactNode;
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  fullWidth?: boolean;
  disabled?: boolean;
  name?: string;
  value?: string;
  formAction?: (fd: FormData) => void | Promise<void>;
  testId?: string;
  "aria-label"?: string;
}) {
  const { pending, data } = useFormStatus();
  // one of several buttons in a form: only the one pressed says it is working
  const pressed = pending && (name === undefined || data.get(name) === value);
  const label = pressed
    ? (pendingLabel ?? (typeof children === "string" ? `${children}…` : children))
    : children;
  return (
    <button
      type="submit"
      name={name}
      value={value}
      formAction={formAction}
      disabled={disabled || pending}
      aria-busy={pressed || undefined}
      aria-label={ariaLabel}
      data-testid={testId}
      className={buttonClasses(variant, size, className, fullWidth)}
    >
      {label}
    </button>
  );
}

/**
 * An on/off switch that submits its form at once: `name` carries the state it asks for, "1" or
 * "0". It shows that state while the action runs, so a click is answered before the server is.
 */
export function SwitchSubmit({
  on,
  name,
  label,
  testId,
}: {
  on: boolean;
  name: string;
  /** What the switch controls; the state itself is announced by the role. */
  label: string;
  testId?: string;
}) {
  const { pending } = useFormStatus();
  const shown = pending ? !on : on;
  return (
    <button
      type="submit"
      role="switch"
      aria-checked={shown}
      aria-label={label}
      name={name}
      value={on ? "0" : "1"}
      disabled={pending}
      data-testid={testId}
      // 24px tall with room around it: the target is larger than the drawing (WCAG 2.5.8)
      className="group -m-1.5 inline-flex shrink-0 rounded-full p-1.5 disabled:opacity-70"
    >
      <span
        className={cn(
          "relative h-6 w-10.5 rounded-full border transition-colors",
          shown ? "border-accent bg-accent" : "border-border-control bg-default",
        )}
      >
        <span
          className={cn(
            "absolute top-1/2 size-4.5 -translate-y-1/2 rounded-full bg-white shadow-surface transition-[inset-inline-start]",
            shown ? "start-5" : "start-0.5 border border-border-control",
          )}
        />
      </span>
    </button>
  );
}

/**
 * A destructive submit that asks first (Nielsen #5): the trigger opens a native modal dialog that
 * names the object and the consequence, with specific buttons ("Cancel reservation" / "Keep it").
 * Place it inside the action's <form>; the dialog's confirm button submits that form. The native
 * dialog traps focus, closes on Escape and returns focus to the trigger.
 */
export function ConfirmSubmit({
  children,
  title,
  body,
  confirmLabel,
  cancelLabel,
  pendingLabel,
  variant = "danger",
  // a trigger may be as quiet as a link; the button that takes something away is not
  confirmVariant = variant === "ghost" ? "danger" : variant,
  size = "sm",
  className,
  testId,
  name,
  value,
  blocked,
  password = false,
  "aria-label": ariaLabel,
}: {
  /** The trigger's text. */
  children: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel: ReactNode;
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  /** The button in the dialog, where the trigger is quieter than what it does. */
  confirmVariant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  testId?: string;
  name?: string;
  value?: string;
  /** The dialog asks for something that is not right yet, and says so in its body. */
  blocked?: boolean;
  /** The server asks a password for this (spec 02 §2.6): the same dialog asks, when it is time. */
  password?: boolean;
  "aria-label"?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { pending } = useFormStatus();
  const identity = useIdentity();
  const [asks, setAsks] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setAsks(password && identity.stale());
          ref.current?.showModal();
        }}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        data-testid={testId}
        className={buttonClasses(variant, size, className)}
      >
        {pending && pendingLabel ? pendingLabel : children}
      </button>
      <ConfirmDialog
        ref={ref}
        title={title}
        body={body}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        variant={confirmVariant}
        blocked={blocked ?? false}
        asksPassword={asks}
        onClose={() => setAsks(false)}
        {...(testId ? { testId: `${testId}-confirm` } : {})}
        {...(name ? { name } : {})}
        {...(value === undefined ? {} : { value })}
      />
    </>
  );
}

/**
 * The question itself, for a trigger that is not a plain button: call `showModal()` on the ref.
 * It sits inside the action's <form>, and closes once the form is on its way.
 */
export function ConfirmDialog({
  ref,
  title,
  body,
  confirmLabel,
  cancelLabel,
  variant = "danger",
  name,
  value,
  testId,
  blocked = false,
  asksPassword = false,
  onClose,
}: {
  ref: RefObject<HTMLDialogElement | null>;
  title: ReactNode;
  body?: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel: ReactNode;
  variant?: ButtonVariant;
  name?: string;
  value?: string;
  testId?: string;
  blocked?: boolean;
  /** Ask for the password in here, and send the form only once it is right. */
  asksPassword?: boolean;
  onClose?: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const { pending } = useFormStatus();
  const { stale, prove, words } = useIdentity();
  const confirm = useRef<HTMLButtonElement>(null);
  const { field, problem, checking, run, reset } = usePasswordCheck(prove);
  useEffect(() => {
    if (pending) ref.current?.close();
  }, [pending, ref]);
  useEffect(() => {
    if (asksPassword) field.current?.focus();
  }, [asksPassword, field]);
  const proveThenSend = async () => {
    if (await run()) confirm.current?.form?.requestSubmit(confirm.current);
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={body ? bodyId : undefined}
      onClose={() => {
        reset();
        onClose?.();
      }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-card border border-border bg-surface p-5 text-start whitespace-normal text-foreground shadow-float backdrop:bg-foreground/40"
    >
      <p id={titleId} className="font-display text-lg font-bold">
        {title}
      </p>
      {body ? (
        <div id={bodyId} className="mt-2 text-sm leading-relaxed text-muted">
          {body}
        </div>
      ) : null}
      {asksPassword ? (
        <PasswordField ref={field} problem={problem} onEnter={() => void proveThenSend()} />
      ) : null}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          autoFocus
          onClick={() => ref.current?.close()}
          className={buttonClasses("secondary", "md", longLabel)}
        >
          {cancelLabel}
        </button>
        <button
          ref={confirm}
          type="submit"
          name={name}
          value={value}
          disabled={blocked}
          onClick={(e) => {
            if (!asksPassword || !stale()) return;
            e.preventDefault();
            void proveThenSend();
          }}
          aria-busy={checking || undefined}
          data-testid={testId}
          className={buttonClasses(
            variant === "danger" ? "primary" : variant,
            "md",
            cn(
              longLabel,
              variant === "danger" && "bg-danger hover:bg-danger/90",
              checking && "opacity-60",
            ),
          )}
        >
          {checking ? words.checking : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Say something to screen-reader users without moving focus (WCAG 4.1.3): the one polite live
 * region the root layout mounts. Clearing first makes a repeated message announce again.
 */
export function announce(message: string): void {
  const el = typeof document === "undefined" ? null : document.getElementById("pms-announcer");
  if (!el) return;
  el.textContent = "";
  window.setTimeout(() => {
    el.textContent = message;
  }, 50);
}
