"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Alert, announce, Button, cn } from "@/components/ui";
import {
  phoneState,
  setMark,
  subscribe,
  unsubscribe,
  type BrowserSubscription,
  type PhoneState,
} from "@/lib/phone-browser";
import type { SwitchedOn } from "@/server/phone";

/** asked: the browser's own question got no answer. silent: on, but the first message was not taken. */
export type PhoneProblem = "asked" | "unreachable" | "silent" | "failed";

export interface PhoneWords {
  off: string;
  offLine: string;
  start: string;
  on: string;
  onLine: string;
  stop: string;
  blocked: string;
  blockedLine: string;
  /** Where nothing can ring at all; left out, nothing is shown there. */
  none?: string;
  noneLine?: string;
  install: string;
  /** To the Home Screen of an iPhone: Share, the entry in the list, and opening it from there. */
  steps: readonly [string, string, string];
  problems: Record<PhoneProblem, string>;
}

/**
 * Notifications on this very device (spec 09 §9.13): what is possible here, and the one button for
 * it. The same for the team and for a cleaner without an account.
 */
export function PhoneSwitch({
  who,
  publicKey,
  known,
  words: w,
  register,
  keep,
  stop,
  title: heading,
  className,
  children,
}: {
  who: string;
  publicKey: string;
  /** Whether this browser is on the list of the server; left out where only the browser knows. */
  known?: boolean;
  words: PhoneWords;
  register: (subscription: BrowserSubscription, timezone: string) => Promise<SwitchedOn>;
  /** Tells where this browser is now, when it is on already; false when it is not wanted any more. */
  keep?: (subscription: BrowserSubscription) => Promise<boolean>;
  stop: (endpoint: string) => Promise<unknown>;
  /** Over it, where it is not in a card with a title of its own. */
  title?: string;
  className?: string;
  children?: ReactNode;
}) {
  const [seen, setSeen] = useState<PhoneState>("looking");
  const [problem, setProblem] = useState<PhoneProblem | null>(null);
  const [busy, start] = useTransition();
  useEffect(() => {
    let here = true;
    const look = async () => {
      const now = await phoneState(who);
      if (here) setSeen(now);
      return now;
    };
    const nothing = () => {
      if (here) setSeen("none");
    };
    void look()
      .then(async (now) => {
        if (now !== "on" || !keep || (await keep(await subscribe(publicKey)))) return;
        setMark(who, false);
        await look();
      })
      .catch(nothing);
    // back from the settings of the phone, where it was allowed again
    const again = () => {
      if (document.visibilityState === "visible") void look().catch(nothing);
    };
    document.addEventListener("visibilitychange", again);
    return () => {
      here = false;
      document.removeEventListener("visibilitychange", again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per page: `keep` is an action
  }, [who, publicKey]);

  // taken off the list from another device: this browser has not heard of it yet
  const state = seen === "on" && known === false ? "off" : seen;
  const looks = state === "looking" ? (known ? "on" : "off") : state;

  const turnOn = () => {
    setProblem(null);
    // asked straight from the tap: Safari turns it down otherwise
    const asked = Notification.requestPermission();
    start(async () => {
      try {
        const answer = await asked;
        if (answer !== "granted") {
          setSeen(answer === "denied" ? "blocked" : "off");
          setProblem(answer === "default" ? "asked" : null);
          return;
        }
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const now = await register(await subscribe(publicKey), zone);
        if (!now.on) {
          setProblem("unreachable");
          return;
        }
        setMark(who, true);
        setSeen("on");
        setProblem(now.rang === "sent" ? null : "silent");
        announce(w.on);
      } catch {
        setProblem("failed");
      }
    });
  };
  const turnOff = () => {
    setProblem(null);
    start(async () => {
      try {
        await unsubscribe(who, stop);
        setSeen("off");
        announce(w.off);
      } catch {
        setProblem("failed");
      }
    });
  };

  if (looks === "none" && w.none === undefined) return null;
  const [title, line] = {
    on: [w.on, w.onLine],
    off: [w.off, w.offLine],
    blocked: [w.blocked, w.blockedLine],
    install: [w.install, null],
    none: [w.none, w.noneLine],
  }[looks];
  return (
    <section
      className={cn("flex flex-col gap-4", className)}
      data-testid="phone-switch"
      data-state={state}
    >
      {heading ? <h2 className="text-[15px] font-bold">{heading}</h2> : null}
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${looks === "on" ? "bg-success" : looks === "blocked" ? "bg-warning" : "border-2 border-border-control"}`}
        />
        <div className="min-w-0">
          <p className="font-semibold">{title}</p>
          {line ? <p className="mt-0.5 text-sm leading-relaxed text-muted">{line}</p> : null}
        </div>
      </div>
      {looks === "install" ? <InstallSteps steps={w.steps} /> : null}
      {problem ? (
        <Alert
          tone={problem === "failed" || problem === "unreachable" ? "error" : "warning"}
          data-testid="phone-problem"
          data-code={problem}
        >
          {w.problems[problem]}
        </Alert>
      ) : null}
      {looks === "off" || looks === "on" || children ? (
        <div className="flex flex-wrap items-center gap-2">
          {looks === "off" ? (
            <Button
              disabled={busy || state === "looking"}
              aria-busy={busy || undefined}
              onClick={turnOn}
              data-testid="phone-on"
            >
              {w.start}
            </Button>
          ) : looks === "on" ? (
            <Button
              variant="outline"
              disabled={busy || state === "looking"}
              aria-busy={busy || undefined}
              onClick={turnOff}
              data-testid="phone-off"
            >
              {w.stop}
            </Button>
          ) : null}
          {children}
        </div>
      ) : null}
    </section>
  );
}

function InstallSteps({ steps }: { steps: PhoneWords["steps"] }) {
  return (
    <ol className="flex flex-col gap-3" data-testid="phone-install-steps">
      {steps.map((step, i) => (
        <li key={step} className="flex items-start gap-3 text-sm leading-relaxed">
          <span
            aria-hidden="true"
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-bold text-accent-soft-foreground"
          >
            {i + 1}
          </span>
          <span className="min-w-0">
            {step}
            {i === 0 ? <ShareIcon /> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The square with the arrow that Safari and Chrome on an iPhone show for "Share". */
function ShareIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="ms-1.5 inline-block align-[-4px] text-accent"
    >
      <path d="M12 3v12M8 6.5 12 3l4 3.5" />
      <path d="M8 10H6a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 6 21h12a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 18 10h-2" />
    </svg>
  );
}
