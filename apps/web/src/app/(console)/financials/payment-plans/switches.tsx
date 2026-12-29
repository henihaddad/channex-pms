"use client";

import { useOptimistic, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Switch, useToast } from "@/components/ui";
import { setRemindersAction, switchPlanAction } from "./plans.actions";

/** Saved as soon as it is pressed; it goes back, and says so, when that did not work. */
function useNow(on: boolean, save: (next: boolean) => Promise<void>) {
  const t = useTranslations("paymentPlans");
  const [shown, show] = useOptimistic(on);
  const [, start] = useTransition();
  const [toast, say] = useToast();
  const change = (next: boolean) =>
    start(async () => {
      show(next);
      await save(next).catch(() => say({ text: t("failed"), error: true }));
    });
  return { shown, change, toast };
}

export function PlanSwitch({ id, name, on }: { id: string; name: string; on: boolean }) {
  const t = useTranslations("paymentPlans.list");
  const { shown, change, toast } = useNow(on, (next) => switchPlanAction({ id, on: next }));
  return (
    <>
      <Switch checked={shown} onChange={change} testId="plan-switch" className="py-0">
        <span className="sr-only">{t("switch", { name })}</span>
      </Switch>
      {toast}
    </>
  );
}

export function RemindersSwitch({
  on,
  children,
  hint,
}: {
  on: boolean;
  children: ReactNode;
  hint: string;
}) {
  const { shown, change, toast } = useNow(on, setRemindersAction);
  return (
    <>
      <Switch checked={shown} onChange={change} description={hint} testId="reminders-switch">
        <span className="font-semibold">{children}</span>
      </Switch>
      {toast}
    </>
  );
}
