"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { PayState } from "@/server/guest-pay";
import { CardChallenge, CardField } from "@/components/card-field";
import { HostedPayment, ResumeOnReturn } from "@/components/hosted-payment";
import { Alert, Button, cn, SubmitButton } from "@/components/ui";
import { payAction } from "./pay.actions";

export interface PayOption {
  what: "now" | "all";
  label: string;
  amount: string;
  /** What the same card pays later, when this is chosen and the guest agrees; null when nothing. */
  keepCard: string | null;
}

/** Nobody wants to press "look again" while the bank thinks: these many seconds apart, then it stops. */
const LOOK_AFTER = [4, 6, 10, 20, 40, 60];

/**
 * Paying with a card from the guest's own page (spec 10 §10.4d; persona: the guest): the rest of
 * the stay, or its deposit. The page says amounts, never the browser: this only sends which of
 * them. The card field, a check by the bank, the processor's own page and an answer that is late
 * all end in one sentence above the button, which takes the focus.
 */
export function PayForm({
  purpose,
  options,
  early = null,
  checkout,
  publishableKey,
  returning,
  labels,
}: {
  purpose: "stay" | "deposit";
  /** Empty when there is nothing to pay any more; the last answer stays on the page. */
  options: PayOption[];
  /** Nothing is due yet: the form waits behind a button with these words. */
  early?: string | null;
  checkout: "fields" | "redirect";
  publishableKey: string | null;
  /** The try the guest comes back from, from the address. */
  returning: string | null;
  labels: Record<
    | "choose"
    | "pay"
    | "paying"
    | "hosted"
    | "card"
    | "cardError"
    | "cardSafe"
    | "checking"
    | "paid"
    | "declined"
    | "waiting"
    | "lookAgain"
    | "nothing"
    | "problem"
    | "bankCheck"
    | "bankCheckDone"
    | "notFinished"
    | "goOn",
    string
  >;
}) {
  const formId = `pay-${purpose}`;
  const [state, action] = useActionState<PayState, FormData>(payAction, {});
  const [what, setWhat] = useState<PayOption["what"]>("now");
  const [anyway, setAnyway] = useState(false);
  const chosen = options.find((o) => o.what === what) ?? options[0];
  const answer = useRef<HTMLDivElement>(null);
  const coming = !state.state && returning;
  const attemptId = state.attemptId ?? (coming ? returning : null);
  const busy = Boolean(coming) || state.state === "action" || state.state === "waiting";

  useEffect(() => {
    if (!state.state) return;
    answer.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    answer.current?.focus({ preventScroll: true });
    // a reload must not ask about this try again
    if (state.state !== "action") window.history.replaceState(null, "", window.location.pathname);
  }, [state]);

  const said =
    state.state === "paid"
      ? labels.paid.replace("{amount}", state.amount ?? "")
      : state.state === "declined"
        ? labels.declined.replace("{reason}", state.reason ?? "")
        : state.state === "waiting" || state.state === "nothing" || state.state === "problem"
          ? labels[state.state]
          : null;

  // it stays on the page with nothing to say, so that the next answer finds it, and takes no room
  const empty = !said && !busy && !chosen;
  return (
    <form
      id={formId}
      action={action}
      className={cn("flex flex-col gap-3.5", empty && "hidden")}
      data-testid={formId}
      data-state={state.state ?? "ready"}
    >
      <input type="hidden" name="purpose" value={purpose} />
      {attemptId ? <input type="hidden" name="attemptId" value={attemptId} /> : null}
      {said ? (
        <div ref={answer} tabIndex={-1} className="outline-none" data-testid={`${formId}-answer`}>
          <Alert
            tone={
              state.state === "paid" ? "success" : state.state === "declined" ? "error" : "info"
            }
          >
            {said}
          </Alert>
        </div>
      ) : null}
      {coming ? (
        <>
          <p role="status" className="text-sm">
            {labels.checking}
          </p>
          <ResumeOnReturn formId={formId} />
        </>
      ) : state.state === "waiting" ? (
        <>
          <LookAgain formId={formId} />
          <SubmitButton variant="secondary" className="self-start" pendingLabel={labels.checking}>
            {labels.lookAgain}
          </SubmitButton>
        </>
      ) : state.state === "action" && state.nextAction?.startsWith("https://") ? (
        <div ref={answer} tabIndex={-1} className="flex flex-col gap-3 outline-none">
          <p className="text-sm">{state.again ? labels.notFinished : labels.hosted}</p>
          <HostedPayment url={state.nextAction} go={!state.again} label={labels.goOn} />
        </div>
      ) : state.state === "action" ? (
        <div ref={answer} tabIndex={-1} className="flex flex-col gap-3 outline-none">
          <p className="text-sm" data-testid="requires-action">
            {labels.bankCheck}
          </p>
          <CardChallenge
            formId={formId}
            clientSecret={state.nextAction ?? ""}
            publishableKey={publishableKey}
            errorLabel={labels.cardError}
          />
          <SubmitButton testId="complete-3ds" className="self-start" pendingLabel={labels.checking}>
            {labels.bankCheckDone}
          </SubmitButton>
        </div>
      ) : null}
      {busy || !chosen ? null : early && !anyway ? (
        <Button
          type="button"
          variant="secondary"
          className="self-start"
          onClick={() => setAnyway(true)}
          data-testid={`${formId}-early`}
        >
          {early}
        </Button>
      ) : (
        <>
          {options.length > 1 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-sm font-semibold text-foreground">
                {labels.choose}
              </legend>
              {options.map((o) => (
                <label
                  key={o.what}
                  className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border px-3.5 py-3 text-sm has-checked:border-accent has-checked:bg-accent-soft/40"
                >
                  <input
                    type="radio"
                    name="what"
                    value={o.what}
                    checked={chosen.what === o.what}
                    onChange={() => setWhat(o.what)}
                    className="size-4 accent-accent"
                  />
                  <span className="flex-1">{o.label}</span>
                  <strong className="tabular-nums">{o.amount}</strong>
                </label>
              ))}
            </fieldset>
          ) : (
            <input type="hidden" name="what" value={chosen.what} />
          )}
          {checkout === "redirect" ? (
            <p className="text-[13px] leading-relaxed text-muted">{labels.hosted}</p>
          ) : (
            <CardField
              formId={formId}
              name="cardToken"
              label={labels.card}
              hint={labels.cardSafe}
              publishableKey={publishableKey}
              errorLabel={labels.cardError}
            />
          )}
          {chosen.keepCard ? (
            <label className="flex items-start gap-2.5 text-[13px] leading-normal">
              <input
                type="checkbox"
                name="keepCard"
                className="mt-0.5 size-4 shrink-0 accent-accent"
                data-testid="keep-card"
              />
              <span>{chosen.keepCard}</span>
            </label>
          ) : null}
          <SubmitButton
            size="lg"
            fullWidth
            testId={`${formId}-submit`}
            pendingLabel={labels.paying}
          >
            {labels.pay.replace("{amount}", chosen.amount)}
          </SubmitButton>
        </>
      )}
    </form>
  );
}

/** Ask by itself for an answer that is late, less and less often, so that nobody pays twice. */
function LookAgain({ formId }: { formId: string }) {
  const [looks, setLooks] = useState(0);
  const wait = LOOK_AFTER[looks];
  useEffect(() => {
    if (wait === undefined) return;
    const timer = setTimeout(() => {
      setLooks((n) => n + 1);
      (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
    }, wait * 1000);
    return () => clearTimeout(timer);
  }, [formId, wait]);
  return null;
}
