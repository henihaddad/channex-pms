"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CardChallenge } from "@/components/card-field";
import { HostedPayment } from "@/components/hosted-payment";
import { Alert, Button } from "@/components/ui";
import type { PayStep } from "@/lib/pay-step";

/** Seconds until the page asks again, longer each time; after that the guest does. */
const WAITS = [3, 6, 12, 24, 30, 30, 60, 60];
/** After this many questions in vain the guest reads that they need not stay. */
const LONG = 3;

const sendAgain = (formId: string): void =>
  (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();

/**
 * A payment on one of the guest's pages, one step at a time (spec 10 §10.4, §10.4d). First what the
 * form asks for (`children`, with the card in it). When it is not through at once, one of these
 * stands in its place: a check by the guest's bank, the page of a processor of its own, or an answer
 * that has not come. The form is then sent without a card, and the server looks up what became of
 * the payment they began: nobody pays twice, however often they press or open the page again.
 */
export function PaySteps({
  formId,
  state,
  pending,
  publishableKey,
  resume,
  hint,
  notFinished,
  again,
  frame = (step) => step,
  children,
}: {
  formId: string;
  state: PayStep;
  pending: boolean;
  publishableKey: string | null;
  /** They come back to a payment they began: what became of it, before anything else. */
  resume: boolean;
  /** On the way to a page of the processor's own, and back from it without having paid. */
  hint: string;
  notFinished: string;
  /** Back to the fields from the processor's page; left out where there is nothing to change. */
  again?: string;
  /** What a step stands in, where the page has a card of its own for each part. */
  frame?: (step: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("paying");
  const round = state.round ?? 0;
  /** The answer after which they asked for the fields again, instead of going on with it. */
  const [anew, setAnew] = useState<number | null>(null);
  const page = state.requiresAction?.startsWith("https://") ? state.requiresAction : null;
  if (anew === round) return children;
  if (state.waiting)
    return frame(
      <>
        <Back />
        <Waiting formId={formId} round={round} pending={pending} />
      </>,
    );
  if (resume && round === 0)
    return frame(
      <>
        <Back />
        <p className="text-sm" role="status" data-testid="checking-payment">
          {t("checking")}
        </p>
        <AskNow formId={formId} />
      </>,
    );
  if (page)
    return frame(
      <>
        <p className="text-sm" data-testid="requires-action">
          {resume && round === 1 ? notFinished : hint}
        </p>
        <HostedPayment url={page} go={!resume || round > 1} label={t("goOn")} />
        {again ? (
          <Button variant="ghost" onClick={() => setAnew(round)} data-testid="pay-anew">
            {again}
          </Button>
        ) : null}
      </>,
    );
  if (state.requiresAction)
    return frame(
      <>
        <p className="text-sm" data-testid="requires-action">
          {t("bankAsks")}
        </p>
        <CardChallenge
          formId={formId}
          clientSecret={state.requiresAction}
          publishableKey={publishableKey}
          errorLabel={t("cardError")}
        />
        <Button type="submit" size="lg" fullWidth disabled={pending} data-testid="complete-3ds">
          {t("bankDone")}
        </Button>
        <Button variant="ghost" onClick={() => setAnew(round)} data-testid="pay-anew">
          {t("otherCard")}
        </Button>
      </>,
    );
  return children;
}

/** Sent along by a form that only wants to know: no new page is opened for it. */
const Back = () => <input type="hidden" name="back" value="1" />;

/** Ask what became of the payment as soon as the page is there. */
function AskNow({ formId }: { formId: string }) {
  useEffect(() => {
    const now = setTimeout(() => sendAgain(formId), 0);
    return () => clearTimeout(now);
  }, [formId]);
  return null;
}

/** Nobody knows yet. The page asks again by itself; whoever closes it hears by mail. */
function Waiting({ formId, round, pending }: { formId: string; round: number; pending: boolean }) {
  const t = useTranslations("paying");
  const [first] = useState(round);
  const asked = round - first;
  useEffect(() => {
    const wait = WAITS[asked];
    if (wait === undefined) return;
    const next = setTimeout(() => sendAgain(formId), wait * 1000);
    return () => clearTimeout(next);
  }, [formId, asked]);
  return (
    <div className="flex flex-col gap-3" data-testid="payment-waiting" role="status">
      <p className="flex items-start gap-3 text-sm leading-relaxed">
        <span
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 animate-spin rounded-full border-2 border-accent border-e-transparent motion-reduce:animate-none"
        />
        <span>
          {t("waiting")}
          {asked >= LONG ? <span className="mt-2 block text-muted">{t("waitingLong")}</span> : null}
        </span>
      </p>
      {asked >= LONG ? (
        <Button type="submit" variant="outline" disabled={pending} data-testid="look-again">
          {t("lookAgain")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * What went wrong, beside the button that was pressed. It takes the focus with every answer, so a
 * phone scrolls to it and a screen reader reads it.
 */
export function Problem({ round, children }: { round: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    box.current?.focus({ preventScroll: true });
  }, [round]);
  return (
    <div ref={box} tabIndex={-1} className="outline-none" role="alert">
      <Alert live={false}>{children}</Alert>
    </div>
  );
}
