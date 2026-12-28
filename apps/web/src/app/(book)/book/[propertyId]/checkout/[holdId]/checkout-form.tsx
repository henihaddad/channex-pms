"use client";

import type React from "react";
import { useActionState, useEffect, useRef } from "react";
import { confirmAction, type ConfirmState } from "../../../book.actions";
import { Alert, Button, Field, LinkButton, TextareaField } from "@/components/ui";
import { CardChallenge, CardField } from "@/components/card-field";
import { HostedPayment, ResumeOnReturn } from "@/components/hosted-payment";

const FORM_ID = "checkout-form";

/** A numbered white section of the checkout ("1 · Who is staying"). */
function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface p-5">
      {title ? <h2 className="text-[17px] font-semibold text-foreground">{title}</h2> : null}
      {children}
    </section>
  );
}

type Guest = {
  name: string;
  surname: string;
  email: string;
  phone: string | null;
  requests?: string | null;
  consent?: boolean;
};

/** After these there is nothing left to confirm: the hold has ended, one way or the other. */
const ENDED = new Set(["hold_gone", "not_available", "paid_back", "paid_waiting", "not_taken"]);
/** Where another try leads nowhere: it would be another payment, or be refused again. */
const NO_OTHER_TRY = new Set(["paid_waiting", "not_taken"]);

/**
 * One form, one idempotency key (BE-6): a double click sends the same key twice and
 * gets the same booking. A declined card gets a fresh key so the retry is a new
 * attempt. The card is entered in Stripe's hosted field mounted on the marked element
 * and never reaches us; with no publishable key the field takes a token, which is what
 * the fake provider expects (spec 10 §10.4). With Whop (`paymentMode` "redirect") there is
 * no card field: the confirm sends the guest to Whop's page, and coming back (`returning`)
 * confirms again by itself. The guest accepts the rate's terms before
 * paying (BE-1: nothing about the cancellation policy is a surprise). What went wrong
 * shows next to the button that was pressed, and takes the focus so a phone scrolls to it.
 */
export function CheckoutForm({
  holdId,
  idempotencyKey,
  propertyHref,
  embed,
  takesCard,
  guest,
  publishableKey,
  paymentMode = "fields",
  returning = false,
  paymentLines,
  howToPay,
  acceptLine,
  labels,
}: {
  holdId: string;
  idempotencyKey: string;
  /** Back to the same nights, for when this hold has ended. */
  propertyHref: string;
  embed: boolean;
  /** A card pays now, or is kept for what comes later. */
  takesCard: boolean;
  guest: Guest | null;
  publishableKey: string | null;
  paymentMode?: "fields" | "redirect";
  returning?: boolean;
  /** What is paid when, and what the card is kept for: one sentence each. */
  paymentLines: string[];
  /** The host's own words on paying without a card. */
  howToPay: string | null;
  acceptLine: string;
  labels: Record<string, string>;
}) {
  const [state, action, pending] = useActionState<ConfirmState, FormData>(confirmAction, {});
  const key = state.idempotencyKey ?? idempotencyKey;
  // React resets a form after its action; remount the fields with what the guest typed
  const g: Guest | null = state.guest ?? guest;
  const problem =
    state.error ?? (state.declined ? labels.declined!.replace("{reason}", state.declined) : null);
  const problemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!problem || !problemRef.current) return;
    problemRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    problemRef.current.focus({ preventScroll: true });
  }, [state, problem]);
  const problemAlert = problem ? (
    <div ref={problemRef} tabIndex={-1} className="outline-none" role="alert">
      <Alert live={false}>
        {state.declined ? <span data-testid="declined">{problem}</span> : problem}
      </Alert>
    </div>
  ) : null;
  if (state.errorCode && ENDED.has(state.errorCode))
    return (
      <Section>
        {problemAlert}
        {NO_OTHER_TRY.has(state.errorCode) ? null : (
          <LinkButton href={propertyHref} className="self-start" data-testid="search-again">
            {labels.searchAgain}
          </LinkButton>
        )}
      </Section>
    );
  return (
    <form id={FORM_ID} action={action} className="flex flex-col gap-5" data-testid="checkout-form">
      <input type="hidden" name="holdId" value={holdId} />
      <input type="hidden" name="idempotencyKey" value={key} />
      {embed ? <input type="hidden" name="embed" value="1" /> : null}
      {returning && !state.requiresAction && !state.declined && !state.error ? (
        <Section title={labels.payment}>
          {g?.email ? <input type="hidden" name="email" value={g.email} /> : null}
          <p className="text-sm" data-testid="checking-payment" role="status">
            {labels.checkingPayment}
          </p>
          <ResumeOnReturn formId={FORM_ID} />
        </Section>
      ) : state.requiresAction?.startsWith("https://") ? (
        <Section title={labels.payment}>
          {g?.email ? <input type="hidden" name="email" value={g.email} /> : null}
          <p className="text-sm" data-testid="requires-action">
            {returning ? labels.paymentNotFinished : labels.hostedPaymentHint}
          </p>
          {problemAlert}
          <HostedPayment
            url={state.requiresAction}
            go={!returning}
            label={labels.continueToPayment!}
          />
        </Section>
      ) : state.requiresAction ? (
        <Section title={labels.payment}>
          <p className="text-sm" data-testid="requires-action">
            {labels.requiresAction}
          </p>
          <CardChallenge
            formId={FORM_ID}
            clientSecret={state.requiresAction}
            publishableKey={publishableKey}
            errorLabel={labels.cardError!}
          />
          {problemAlert}
          <Button type="submit" disabled={pending} data-testid="complete-3ds">
            {labels.completeVerification}
          </Button>
        </Section>
      ) : (
        <>
          <Section title={labels.whoIsStaying}>
            <div className="grid gap-3.5 sm:grid-cols-2" key={key}>
              <Field
                label={labels.firstName!}
                name="firstName"
                autoComplete="given-name"
                defaultValue={g?.name}
              />
              <Field
                label={labels.lastName!}
                name="lastName"
                autoComplete="family-name"
                defaultValue={g?.surname}
              />
              <Field
                label={labels.email!}
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                defaultValue={g?.email}
                description={labels.emailHint}
              />
              <Field
                label={labels.phone!}
                name="phone"
                type="tel"
                required={false}
                autoComplete="tel"
                defaultValue={g?.phone ?? undefined}
              />
            </div>
            <div className="flex flex-col gap-3.5" key={`${key}-more`}>
              <TextareaField
                label={labels.requests!}
                name="requests"
                rows={2}
                placeholder={labels.requestsPlaceholder}
                defaultValue={g?.requests ?? undefined}
              />
              <label className="inline-flex items-center gap-2.5 text-[13px] text-muted">
                <input
                  type="checkbox"
                  name="consent"
                  defaultChecked={g?.consent ?? false}
                  className="size-4 accent-accent"
                />
                {labels.consent}
              </label>
            </div>
          </Section>
          <Section title={labels.payment}>
            {paymentLines.length > 0 ? (
              <div
                className="flex flex-col gap-1.5 text-[13px] leading-relaxed text-muted"
                data-testid="payment-lines"
              >
                {paymentLines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            ) : null}
            {howToPay ? (
              <div className="rounded-xl bg-default p-3 text-sm" data-testid="how-to-pay">
                <strong className="block text-[13px]">{labels.howToPay}</strong>
                <p className="as-written mt-1 whitespace-pre-line">{howToPay}</p>
              </div>
            ) : null}
            {takesCard && paymentMode === "redirect" ? (
              <p className="text-[13px] leading-relaxed text-muted" data-testid="hosted-payment">
                {labels.hostedPaymentHint}
              </p>
            ) : takesCard ? (
              <div data-payment-mount>
                <CardField
                  formId={FORM_ID}
                  name="cardToken"
                  label={labels.cardToken!}
                  publishableKey={publishableKey}
                  errorLabel={labels.cardError!}
                />
              </div>
            ) : null}
          </Section>
          <Section>
            <label className="flex items-start gap-2.5 text-[13px] leading-normal">
              <input
                type="checkbox"
                name="accept"
                required
                className="mt-0.5 size-4 shrink-0 accent-accent"
                data-testid="accept-terms"
              />
              <span>{acceptLine}</span>
            </label>
          </Section>
          {problemAlert}
          <Button
            type="submit"
            size="lg"
            disabled={pending}
            aria-busy={pending || undefined}
            fullWidth
            className="h-12 text-base"
            data-testid="confirm-booking"
          >
            {pending ? labels.confirming : labels.confirm}
          </Button>
          <p className="text-xs text-muted">{labels.afterConfirm}</p>
        </>
      )}
    </form>
  );
}
