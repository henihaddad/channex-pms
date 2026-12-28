import type { ReactNode } from "react";
import { planRefund, type Payment } from "@pms/core";
import { May } from "@/components/doors";
import { Alert, ConfirmSubmit, Input } from "@/components/ui";
import type { MoneyOutcome } from "@/server/money";
import { giveBackAction } from "../reservations.actions";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** The reason that every refund asks for (spec 08 §8.9), inside the dialog of its button. */
export function ReasonField({
  id,
  label,
  defaultValue,
}: {
  id: string;
  label: string;
  defaultValue?: string;
}) {
  return (
    <span className="flex flex-col gap-1.5 text-foreground">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <Input id={id} name="reason" required defaultValue={defaultValue} />
    </span>
  );
}

/** What came of the last refund, where the person who asked for it is looking. */
export function MoneyNews({ outcome, t }: { outcome: MoneyOutcome | null; t: Say }) {
  if (!outcome) return null;
  return (
    <Alert
      tone={outcome === "sent" || outcome === "noted" ? "success" : "error"}
      className="mb-3"
      data-testid="money-outcome"
      data-outcome={outcome}
      title={t(`outcome.${outcome}.title`)}
    >
      {t(`outcome.${outcome}.body`)}
    </Alert>
  );
}

/**
 * The guest has paid more than they owe: after a cancellation, a shorter stay or a lower price.
 * One button sends back what can go back to a card; the other writes down what somebody gave
 * back themselves. Neither happens by itself (persona: finance, owner-operator).
 */
export function GiveBack({
  creditMinor,
  payments,
  canSend,
  cancelled,
  hidden,
  cur,
  t,
}: {
  creditMinor: number;
  payments: readonly Payment[];
  canSend: boolean;
  cancelled: boolean;
  hidden: ReactNode;
  cur: (minor: number) => string;
  t: Say;
}) {
  const online = canSend
    ? planRefund(payments, creditMinor).online.reduce((a, p) => a + p.amountMinor, 0)
    : 0;
  const rest = creditMinor - online;
  const reason = t(cancelled ? "reasonCancelled" : "reasonTooMuch");
  return (
    <section
      className="mb-3 flex flex-col gap-3 rounded-control border border-warning/40 bg-warning-soft/40 px-4 py-3 text-sm"
      data-testid="give-back"
    >
      <div>
        <strong className="block font-semibold">
          {t("toGiveBack", { amount: cur(creditMinor) })}
        </strong>
        <p className="text-muted">
          {online === 0
            ? t(canSend ? "byHandOnly" : "noService")
            : rest > 0
              ? t("both", { online: cur(online), rest: cur(rest) })
              : t("toCard")}
        </p>
      </div>
      <May do="payment:refund">
        <div className="flex flex-wrap gap-2">
          {online > 0 ? (
            <form action={giveBackAction}>
              {hidden}
              <input type="hidden" name="way" value="card" />
              <ConfirmSubmit
                variant="primary"
                title={t("sendTitle", { amount: cur(online) })}
                body={
                  <span className="flex flex-col gap-3">
                    <span>{t("sendBody")}</span>
                    <ReasonField id="give-back-reason" label={t("reason")} defaultValue={reason} />
                  </span>
                }
                confirmLabel={t("send", { amount: cur(online) })}
                cancelLabel={t("notNow")}
                pendingLabel={t("sending")}
                testId="send-back"
              >
                {t("send", { amount: cur(online) })}
              </ConfirmSubmit>
            </form>
          ) : null}
          <form action={giveBackAction}>
            {hidden}
            <input type="hidden" name="way" value="hand" />
            <ConfirmSubmit
              variant="secondary"
              title={t("noteTitle", { amount: cur(creditMinor) })}
              body={
                <span className="flex flex-col gap-3">
                  <span>{t("noteBody")}</span>
                  <ReasonField id="noted-reason" label={t("reason")} defaultValue={reason} />
                </span>
              }
              confirmLabel={t("noteConfirm")}
              cancelLabel={t("notNow")}
              testId="gave-back"
            >
              {t("note")}
            </ConfirmSubmit>
          </form>
        </div>
      </May>
    </section>
  );
}
