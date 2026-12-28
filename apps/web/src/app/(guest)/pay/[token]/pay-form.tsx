"use client";

import { useActionState, useEffect, useRef } from "react";
import { CardChallenge, CardField } from "@/components/card-field";
import { HostedPayment, ResumeOnReturn } from "@/components/hosted-payment";
import { Alert, Button } from "@/components/ui";
import { linkOpenedAction, payLinkAction, type PayState } from "./pay.actions";

const FORM_ID = "pay-form";

/**
 * Paying a link (spec 10 §10.4c). The card is entered in Stripe's hosted field and never reaches
 * us; with a hosted checkout (`paymentMode` "redirect") the guest pays on the service's page and
 * comes back here (`returning`), where the form asks once what became of it.
 */
export function PayForm({
  link,
  publishableKey,
  paymentMode,
  returning,
  labels,
}: {
  link: string;
  publishableKey: string | null;
  paymentMode: "fields" | "redirect";
  returning: boolean;
  labels: Record<
    | "pay"
    | "paying"
    | "card"
    | "cardError"
    | "safe"
    | "requiresAction"
    | "completeVerification"
    | "continueToPayment"
    | "checkingPayment"
    | "notFinished"
    | "declined",
    string
  >;
}) {
  const [state, action, pending] = useActionState<PayState, FormData>(payLinkAction, {});
  const problem =
    state.error ?? (state.declined ? labels.declined.replace("{reason}", state.declined) : null);
  const problemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!problem || !problemRef.current) return;
    problemRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    problemRef.current.focus({ preventScroll: true });
  }, [state, problem]);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void linkOpenedAction(link);
  }, [link]);
  const hosted = state.requiresAction?.startsWith("https://") === true;
  const checking = returning && !state.requiresAction && !problem;
  return (
    <form id={FORM_ID} action={action} className="flex flex-col gap-4" data-testid="pay-form">
      <input type="hidden" name="link" value={link} />
      {checking ? (
        <>
          <p className="text-sm" role="status" data-testid="checking-payment">
            {labels.checkingPayment}
          </p>
          <ResumeOnReturn formId={FORM_ID} />
        </>
      ) : hosted ? (
        <>
          <p className="text-sm" data-testid="requires-action">
            {returning ? labels.notFinished : labels.safe}
          </p>
          <HostedPayment
            url={state.requiresAction!}
            go={!returning}
            label={labels.continueToPayment}
          />
        </>
      ) : state.requiresAction ? (
        <>
          <p className="text-sm" data-testid="requires-action">
            {labels.requiresAction}
          </p>
          <CardChallenge
            formId={FORM_ID}
            clientSecret={state.requiresAction}
            publishableKey={publishableKey}
            errorLabel={labels.cardError}
          />
          <Button type="submit" disabled={pending} data-testid="complete-3ds">
            {labels.completeVerification}
          </Button>
        </>
      ) : (
        <>
          {paymentMode === "fields" ? (
            <CardField
              formId={FORM_ID}
              name="cardToken"
              label={labels.card}
              publishableKey={publishableKey}
              errorLabel={labels.cardError}
            />
          ) : null}
          {problem ? (
            <div ref={problemRef} tabIndex={-1} className="outline-none" role="alert">
              <Alert live={false} data-testid={state.declined ? "declined" : "pay-problem"}>
                {problem}
              </Alert>
            </div>
          ) : null}
          <Button
            type="submit"
            size="lg"
            fullWidth
            disabled={pending}
            aria-busy={pending || undefined}
            className="h-12 text-base"
            data-testid="pay"
          >
            {pending ? labels.paying : labels.pay}
          </Button>
          <p className="text-[13px] leading-relaxed text-muted">{labels.safe}</p>
        </>
      )}
    </form>
  );
}
