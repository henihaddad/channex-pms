"use client";

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { MoneyAnswer } from "@/server/guest-money";
import { Alert, Button, Checkbox, Input, KeptForm, buttonClasses } from "@/components/ui";
import type { ButtonVariant } from "@/components/ui/button";

interface Desk {
  say: (a: MoneyAnswer) => void;
  /** The one form that is open under the buttons. */
  open: string | null;
  toggle: (name: string) => void;
}
const DeskContext = createContext<Desk>({ say: () => {}, open: null, toggle: () => {} });

/**
 * Where the answers of the Money card's buttons are said. A button often goes away with what it did
 * (a debt is paid, a deposit is waived), so its good news stands up here and takes the focus; bad
 * news stays next to the form it is about.
 */
export function MoneyDesk({
  labels,
  children,
}: {
  labels: { link: string; copy: string; copied: string };
  children: ReactNode;
}) {
  const [answer, setAnswer] = useState<MoneyAnswer>({});
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (answer.ok) ref.current?.focus();
  }, [answer]);
  return (
    <DeskContext
      value={{
        open,
        toggle: (name) => setOpen((now) => (now === name ? null : name)),
        say: (a) => {
          setAnswer(a.ok ? a : {});
          if (a.ok) setOpen(null);
        },
      }}
    >
      {answer.ok ? (
        <Alert ref={ref} tabIndex={-1} tone="success" data-testid="money-answer">
          {answer.ok}
          {answer.link ? <LinkBox url={answer.link} labels={labels} /> : null}
        </Alert>
      ) : null}
      {children}
    </DeskContext>
  );
}

/** The link, to read, select or copy: a browser may refuse to copy by itself. */
function LinkBox({
  url,
  labels,
}: {
  url: string;
  labels: { link: string; copy: string; copied: string };
}) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <span className="mt-2 flex items-center gap-2">
      <Input
        ref={ref}
        readOnly
        value={url}
        aria-label={labels.link}
        data-testid="pay-link"
        dir="ltr"
        className="min-w-0 flex-1 text-foreground"
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          ref.current?.select();
          void navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => undefined,
          );
        }}
      >
        {copied ? labels.copied : labels.copy}
      </Button>
    </span>
  );
}

/** Opens and closes the form of the same name below the row of buttons. */
export function PanelButton({
  name,
  children,
  variant = "secondary",
  hotkey,
  testId,
}: {
  name: string;
  children: ReactNode;
  variant?: ButtonVariant;
  hotkey?: string;
  testId?: string;
}) {
  const desk = useContext(DeskContext);
  return (
    <button
      type="button"
      className={buttonClasses(variant, "md")}
      aria-expanded={desk.open === name}
      aria-controls={`panel-${name}`}
      data-hotkey={hotkey}
      data-testid={testId}
      onClick={() => desk.toggle(name)}
    >
      {children}
    </button>
  );
}

/** A form that opens under the buttons, ready to type in. */
export function Panel({ name, children }: { name: string; children: ReactNode }) {
  const { open } = useContext(DeskContext);
  const ref = useRef<HTMLDivElement>(null);
  const shown = open === name;
  useEffect(() => {
    if (shown) ref.current?.querySelector<HTMLElement>("input:not([type=hidden]), select")?.focus();
  }, [shown]);
  return (
    <div
      ref={ref}
      id={`panel-${name}`}
      hidden={!shown}
      className="rounded-card border border-border p-4"
    >
      {children}
    </div>
  );
}

/**
 * One thing to do about this stay's money. Says what went wrong right here; see `MoneyDesk`. A form
 * that is only a button in a row takes no box of its own, so what it says stands under the row.
 */
export function MoneyForm({
  action,
  stay,
  children,
  className = "contents",
  sure,
  testId,
}: {
  action: (prev: MoneyAnswer, fd: FormData) => Promise<MoneyAnswer>;
  stay: { bookingId: string; propertyId: string };
  children: ReactNode;
  /** Left out for a form that is one button in a row. */
  className?: string;
  /** The box that says "yes, it is right" when more than is open was typed. */
  sure?: string;
  testId?: string;
}) {
  const desk = useContext(DeskContext);
  const [answer, run] = useActionState(async (prev: MoneyAnswer, fd: FormData) => {
    const a = await action(prev, fd);
    desk.say(a);
    return a;
  }, {});
  return (
    <KeptForm
      action={run}
      done={answer.ok ? answer : null}
      className={className}
      data-testid={testId}
    >
      <input type="hidden" name="bookingId" value={stay.bookingId} />
      <input type="hidden" name="propertyId" value={stay.propertyId} />
      {children}
      {answer.error ? (
        <Alert className="order-last w-full" data-testid="money-problem">
          {answer.error}
          {answer.unsure && sure ? (
            <span className="mt-2 block">
              <Checkbox name="sure">{sure}</Checkbox>
            </span>
          ) : null}
        </Alert>
      ) : null}
    </KeptForm>
  );
}
