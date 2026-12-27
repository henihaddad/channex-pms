"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { buttonClasses } from "./button";
import { cn } from "./cn";
import { controlClasses, controlHeight } from "./controls";

export interface IdentityWords {
  title: string;
  password: string;
  hint: string;
  /** The button, where nothing better names what the person is doing. */
  confirm: string;
  checking: string;
  cancel: string;
  empty: string;
}

interface Identity {
  /** Would the server ask for the password now? */
  stale: () => boolean;
  /** Check a password; the answer is what went wrong, in words, or null. */
  prove: (password: string) => Promise<string | null>;
  /** Ask in a dialog of its own; true once it was right. `doing` is what the person pressed. */
  ask: (doing?: string) => Promise<boolean>;
  words: IdentityWords;
  email: string;
}

const nobodyAsks: Identity = {
  stale: () => false,
  prove: () => Promise.resolve(null),
  ask: () => Promise.resolve(true),
  words: { title: "", password: "", hint: "", confirm: "", checking: "", cancel: "", empty: "" },
  email: "",
};
const IdentityContext = createContext<Identity>(nobodyAsks);

/** For a button that needs the password and is not part of a form. */
export const useIdentity = (): Identity => useContext(IdentityContext);

/** The server decides; asking a little early keeps the person on the page. */
const EARLY_MS = 15_000;

/**
 * Sensitive actions ask for the password again after five minutes (spec 02 §2.6). They ask on the
 * page the person is on, before the form goes out: what was typed stays, and the action goes on by
 * itself once the password is right. Without this the server sends them to `/step-up` and back, to
 * an empty form.
 */
export function IdentityProvider({
  freshFor,
  confirm,
  email,
  words,
  children,
}: {
  /** Seconds the last password still counts; null where nobody is ever asked. */
  freshFor: number | null;
  confirm: (fd: FormData) => Promise<{ error: string | null; freshFor: number }>;
  email: string;
  words: IdentityWords;
  children: ReactNode;
}) {
  const until = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const settle = useRef<((ok: boolean) => void) | null>(null);
  const [doing, setDoing] = useState("");
  const titleId = useId();
  useEffect(() => {
    until.current = freshFor === null ? Infinity : Date.now() + freshFor * 1000 - EARLY_MS;
  }, [freshFor]);

  const stale = useCallback(() => Date.now() >= until.current, []);
  const prove = useCallback(
    async (password: string) => {
      if (!password) return words.empty;
      const fd = new FormData();
      fd.set("password", password);
      const r = await confirm(fd);
      if (r.error) return r.error;
      until.current = Date.now() + r.freshFor * 1000 - EARLY_MS;
      return null;
    },
    [confirm, words.empty],
  );
  const { field, problem, checking, run, reset } = usePasswordCheck(prove);
  const ask = useCallback(
    (what?: string) => {
      if (Date.now() < until.current) return Promise.resolve(true);
      setDoing(what ?? "");
      dialog.current?.showModal();
      field.current?.focus();
      return new Promise<boolean>((resolve) => {
        settle.current = resolve;
      });
    },
    [field],
  );
  const identity = useMemo(
    () => ({ stale, prove, ask, words, email }),
    [stale, prove, ask, words, email],
  );

  const close = (ok: boolean) => {
    const answer = settle.current;
    settle.current = null;
    dialog.current?.close();
    reset();
    answer?.(ok);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run()) close(true);
  };

  return (
    <IdentityContext.Provider value={identity}>
      {children}
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => close(false)}
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-card border border-border bg-surface p-5 text-start text-foreground shadow-float backdrop:bg-foreground/40"
        data-testid="identity"
      >
        <form onSubmit={(e) => void submit(e)} noValidate>
          <p id={titleId} className="font-display text-lg font-bold">
            {words.title}
          </p>
          <PasswordField ref={field} problem={problem} />
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => close(false)}
              className={buttonClasses("secondary", "md")}
            >
              {words.cancel}
            </button>
            <button
              type="submit"
              aria-busy={checking || undefined}
              className={buttonClasses("primary", "md", cn(checking && "opacity-60"))}
              data-testid="identity-confirm"
            >
              {checking ? words.checking : doing || words.confirm}
            </button>
          </div>
        </form>
      </dialog>
    </IdentityContext.Provider>
  );
}

/** One try at a password: no second one while the first is on its way, and the field after a wrong one. */
export function usePasswordCheck(prove: Identity["prove"]) {
  const field = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const busy = useRef(false);
  const run = async (): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setChecking(true);
    const wrong = await prove(field.current?.value ?? "").finally(() => {
      busy.current = false;
      setChecking(false);
    });
    setProblem(wrong);
    if (wrong) field.current?.select();
    return wrong === null;
  };
  const reset = () => {
    setProblem(null);
    if (field.current) field.current.value = "";
  };
  return { field, problem, checking, run, reset };
}

/**
 * The password, asked for inside another form. It has no name on purpose: it goes to the check and
 * never out with the form, so it can reach no log and no history of changes.
 */
export function PasswordField({
  ref,
  problem,
  onEnter,
}: {
  ref: RefObject<HTMLInputElement | null>;
  problem: string | null;
  /** In a form that has a first button of its own, Enter must mean the one beside this field. */
  onEnter?: () => void;
}) {
  const id = useId();
  const { words, email } = useIdentity();
  return (
    <div className="mt-4 flex flex-col gap-1.5 text-foreground">
      {/* for the password manager: which of its passwords this is */}
      <input type="text" autoComplete="username" value={email} readOnly hidden />
      <label htmlFor={id} className="text-sm font-medium">
        {words.password}
      </label>
      <input
        ref={ref}
        id={id}
        type="password"
        autoComplete="current-password"
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${id}-hint ${id}-problem`}
        className={cn(controlClasses, controlHeight.md)}
        data-testid="identity-password"
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !onEnter) return;
          e.preventDefault();
          onEnter();
        }}
      />
      <p id={`${id}-problem`} role="alert" className="text-sm text-danger empty:hidden">
        {problem}
      </p>
      <p id={`${id}-hint`} className="text-xs text-muted">
        {words.hint}
      </p>
    </div>
  );
}
