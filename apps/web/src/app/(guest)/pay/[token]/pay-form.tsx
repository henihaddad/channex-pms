"use client";

import { useActionState, useEffect, useRef } from "react";
import { Alert, Button } from "@/components/ui";
import { CardChallenge, CardField } from "@/components/card-field";
import { HostedPayment, ResumeOnReturn } from "@/components/hosted-payment";
import { payAction, type PayState } from "../pay.actions";

const FORM_ID = "pay-form";

export interface PayLabels {
  card: string;
  cardError: string;
  pay: string;
  paying: string;
  keepCard: string | null;
  requiresAction: string;
  completeVerification: string;
  hostedHint: string;
  continueToPayment: string;
  checking: string;
  notFinished: string;
  /** With `{reason}` in it. */
  declined: string;
}

/**
 * The card for one amount. The same three ways as the checkout: Stripe's own field, a bank's
 * verification answered in place, or a hosted page the guest is sent to and comes back from.
 */
export function PayForm({
  token,
  idempotencyKey,
  publishableKey,
  paymentMode,
  returning,
  labels,
}: {
  token: string;
  idempotencyKey: string;
  publishableKey: string | null;
  paymentMode: "fields" | "redirect";
  /** Back from the hosted page: ask once what became of the payment. */
  returning: boolean;
  labels: PayLabels;
}) {
  const [state, action, pending] = useActionState<PayState, FormData>(payAction, {});
  const problem =
    state.declined !== undefined ? labels.declined.replace("{reason}", state.declined) : null;
  const problemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!problem || !problemRef.current) return;
    problemRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    problemRef.current.focus({ preventScroll: true });
  }, [state, problem]);
  const alert = problem ? (
    <div ref={problemRef} tabIndex={-1} className="outline-none" role="alert">
      <Alert live={false}>
        <span data-testid="declined">{problem}</span>
      </Alert>
    </div>
  ) : null;
  return (
    <form id={FORM_ID} action={action} className="flex flex-col gap-4" data-testid="pay-form">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      {returning && !state.requiresAction && state.declined === undefined ? (
        <>
          <p className="text-sm" role="status" data-testid="checking-payment">
            {labels.checking}
          </p>
          <ResumeOnReturn formId={FORM_ID} />
        </>
      ) : state.requiresAction?.startsWith("https://") ? (
        <>
          <p className="text-sm" data-testid="requires-action">
            {returning ? labels.notFinished : labels.hostedHint}
          </p>
          <HostedPayment
            url={state.requiresAction}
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
          <Button type="submit" size="lg" fullWidth disabled={pending} data-testid="complete-3ds">
            {labels.completeVerification}
          </Button>
        </>
      ) : (
        <>
          {paymentMode === "redirect" ? (
            <p className="text-[13px] leading-relaxed text-muted" data-testid="hosted-payment">
              {labels.hostedHint}
            </p>
          ) : (
            <CardField
              key={state.idempotencyKey ?? idempotencyKey}
              formId={FORM_ID}
              name="cardToken"
              label={labels.card}
              publishableKey={publishableKey}
              errorLabel={labels.cardError}
            />
          )}
          {labels.keepCard ? (
            <label className="flex items-start gap-2.5 text-[13px] leading-normal">
              <input
                type="checkbox"
                name="keepCard"
                className="mt-0.5 size-4 shrink-0 accent-accent"
                data-testid="keep-card"
              />
              <span>{labels.keepCard}</span>
            </label>
          ) : null}
          {alert}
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
        </>
      )}
    </form>
  );
}
