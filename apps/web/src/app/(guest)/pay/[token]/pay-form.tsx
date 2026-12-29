"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui";
import { CardField } from "@/components/card-field";
import { PaySteps, Problem } from "@/components/pay-steps";
import type { PayStep } from "@/lib/pay-step";
import { payAction } from "../pay.actions";

const FORM_ID = "pay-form";

export interface PayLabels {
  pay: string;
  paying: string;
  keepCard: string | null;
  hostedHint: string;
  notFinished: string;
}

/** The card for one amount, and the steps of its payment as at the checkout (spec 10 §10.4d). */
export function PayForm({
  token,
  publishableKey,
  paymentMode,
  resume,
  labels,
}: {
  token: string;
  publishableKey: string | null;
  paymentMode: "fields" | "redirect";
  /** They come back to a payment they began: what became of it, before anything else. */
  resume: boolean;
  labels: PayLabels;
}) {
  const t = useTranslations("paying");
  const [state, action, pending] = useActionState<PayStep, FormData>(payAction, {});
  return (
    <form id={FORM_ID} action={action} className="flex flex-col gap-4" data-testid="pay-form">
      <input type="hidden" name="token" value={token} />
      <PaySteps
        formId={FORM_ID}
        state={state}
        pending={pending}
        publishableKey={publishableKey}
        resume={resume}
        hint={labels.hostedHint}
        notFinished={labels.notFinished}
      >
        <>
          {paymentMode === "redirect" ? (
            <p className="text-[13px] leading-relaxed text-muted" data-testid="hosted-payment">
              {labels.hostedHint}
            </p>
          ) : (
            <CardField
              formId={FORM_ID}
              name="cardToken"
              label={t("card")}
              publishableKey={publishableKey}
              errorLabel={t("cardError")}
              loadError={t("noCardField")}
              loadAgain={t("loadAgain")}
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
          {state.declined ? (
            <Problem round={state.round ?? 0}>
              <span data-testid="declined">{state.declined}</span>
            </Problem>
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
        </>
      </PaySteps>
    </form>
  );
}
