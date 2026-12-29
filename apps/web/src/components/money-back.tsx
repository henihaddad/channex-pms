"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { stepsFor, type StuckStep } from "@pms/core";
import {
  Actions,
  HandedOver,
  MoneyForm,
  type useMoneyHands,
} from "@/app/(console)/reservations/[id]/money-parts";
import { seeToMoneyAction } from "@/app/(console)/reservations/money.actions";
import { Button, Dialog } from "@/components/ui";
import { exactMoney } from "@/lib/format";
import type { Stuck } from "@/server/booking-money";

/**
 * What somebody does about money that did not reach a guest's card (spec 10 §10.4b, PAY-9): two
 * buttons, and which two depends on whether it may have gone all the same. Each is asked about once,
 * because none of them can be taken back. `dotted`: under a line that begins behind its dot.
 */
export function SeeToIt({
  m,
  hands,
  dotted = true,
}: {
  m: Stuck;
  hands: ReturnType<typeof useMoneyHands>;
  dotted?: boolean;
}) {
  const t = useTranslations("reservations.refund");
  const locale = useLocale();
  const [step, setStep] = useState<StuckStep | null>(null);
  const amount = exactMoney(m.amountMinor, m.currency, locale);
  const [first, second] = stepsFor(m.why);
  const close = () => setStep(null);
  return (
    <>
      <Actions dotted={dotted}>
        <Button
          size="sm"
          // it is sent again tomorrow by itself: nobody has to do anything
          variant={m.again ? "secondary" : "primary"}
          data-testid={`stuck-${first}`}
          onClick={() => setStep(first)}
        >
          {t(`step.${first}`)}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          data-testid={`stuck-${second}`}
          onClick={() => setStep(second)}
        >
          {t(`step.${second}`)}
        </Button>
      </Actions>
      <Dialog
        open={step !== null}
        onClose={close}
        title={step ? t(`ask.${step}`, { amount }) : ""}
        description={step ? t(`hint.${step}`) : null}
        testId="stuck-dialog"
      >
        {step ? (
          <MoneyForm
            p={{ ...hands, currency: m.currency, onClose: close }}
            action={seeToMoneyAction}
            extra={{ id: m.id, step, propertyId: m.propertyId, bookingId: m.bookingId ?? "" }}
            submit={t(`step.${step}`)}
            onOk={({ end = "closed" }) => {
              close();
              hands.show({ text: t(`end.${end}`, { amount }) });
            }}
          >
            {step === "byHand" && m.what === "refund" ? (
              <HandedOver defaultValue="bank_transfer" />
            ) : null}
          </MoneyForm>
        ) : null}
      </Dialog>
    </>
  );
}
