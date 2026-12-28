"use client";

import { createContext, use, useActionState, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { RepairStep } from "@pms/core";
import { Alert, Checkbox, Field, Select, SubmitButton } from "@/components/ui";
import { submitKept } from "@/lib/submit-kept";
import type { RepairAnswer } from "@/server/maintenance";
import { saveRepairAction } from "./maintenance.actions";

export interface Choice {
  value: string;
  label: string;
}

const Said = createContext<(text: string) => void>(() => undefined);

/** Says above the list what became of a repair that its last save took off it. */
export function RepairsSaid({ children }: { children: ReactNode }) {
  const [said, say] = useState("");
  return (
    <Said value={say}>
      <div role="status">
        {said ? (
          <Alert tone="success" live={false} data-testid="repairs-said">
            {said}
          </Alert>
        ) : null}
      </div>
      {children}
    </Said>
  );
}

/** What both forms know of a repair. */
interface OneRepair {
  id: string;
  home: string;
  step: RepairStep;
  /** As a host would type it; null once the bill has gone out. */
  cost: string | null;
  currency: string;
  /** The day until which nights are closed for it, as it is read; null when none are. */
  offSale: string | null;
}

function useSave({ home, step, offSale }: OneRepair) {
  const t = useTranslations("repairs");
  const say = use(Said);
  const [answer, action] = useActionState(
    async (was: RepairAnswer | null, fd: FormData): Promise<RepairAnswer> => {
      const now = await saveRepairAction(was, fd);
      const done = (fd.get("step") ?? step) === "closed";
      // it goes to the other list, and this form with it
      if (now.ok && done !== (step === "closed"))
        say(
          [
            t(done ? "nowDone" : "nowToDo", { home }),
            now.billed ? t("nowBilled") : null,
            done && offSale ? t("stillOffSale", { date: offSale }) : null,
          ]
            .filter(Boolean)
            .join(" "),
        );
      return now;
    },
    null,
  );
  return { t, answer, action, wrong: answer && !answer.ok ? answer.code : null };
}

function CostField({ of: r, error }: { of: OneRepair; error: string | undefined }) {
  const t = useTranslations("repairs");
  return (
    <Field
      id={`cost-${r.id}`}
      name="cost"
      label={t("cost", { currency: r.currency })}
      defaultValue={r.cost}
      required={false}
      inputMode="decimal"
      error={error}
      testId="repair-cost"
    />
  );
}

/** For whoever gives the repairs out: how far it is, who has it, what it costs and who pays. */
export function RepairForm({
  repair,
  assigneeId,
  people,
  vendor,
  bill,
}: {
  repair: OneRepair;
  assigneeId: string | null;
  people: Choice[];
  vendor: string | null;
  /** Whose bill it can be, and whether it is to be; null when there is nobody to bill. */
  bill: { owner: string; on: boolean } | null;
}) {
  const { t, answer, action, wrong } = useSave(repair);
  const { id, home, step } = repair;
  return (
    <form
      action={action}
      onSubmit={submitKept(action)}
      className="flex flex-col gap-3"
      aria-label={t("formOf", { home })}
      data-testid="repair-form"
    >
      <input type="hidden" name="repairId" value={id} />
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
        <Select
          id={`who-${id}`}
          name="assigneeId"
          label={t("who")}
          defaultValue={assigneeId ?? ""}
          testId="repair-person"
          options={[{ value: "", label: t("nobodyYet") }, ...people]}
        />
        <Field
          id={`company-${id}`}
          name="vendor"
          label={t("company")}
          defaultValue={vendor}
          required={false}
          maxLength={120}
        />
        <Select
          id={`step-${id}`}
          name="step"
          label={t("step")}
          defaultValue={step}
          testId="repair-step"
          options={(["todo", "in_progress", "closed"] as const).map((s) => ({
            value: s,
            label: t(`steps.${s}`),
          }))}
        />
        {repair.cost === null ? null : (
          <CostField of={repair} error={wrong === "amount" ? t("problem.amount") : undefined} />
        )}
      </div>
      {bill && repair.cost !== null ? (
        <>
          <input type="hidden" name="mayBill" value="1" />
          <Checkbox name="bill" defaultChecked={bill.on}>
            {t("billTo", { owner: bill.owner })}
          </Checkbox>
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SubmitButton
          size="sm"
          testId="save-repair"
          pendingLabel={t("saving")}
          aria-label={t("saveOf", { home })}
        >
          {t("save")}
        </SubmitButton>
        <Answer t={t} answer={answer} />
      </div>
      {wrong && wrong !== "amount" ? <Alert>{t(`problem.${wrong}`)}</Alert> : null}
    </form>
  );
}

/** For whoever does it, often on a ladder: one press to start, one when it is done. */
export function MyRepairForm({ repair }: { repair: OneRepair }) {
  const { t, answer, action, wrong } = useSave(repair);
  const { id, home, step } = repair;
  return (
    <form
      action={action}
      onSubmit={submitKept(action)}
      className="flex flex-col gap-3"
      aria-label={t("formOf", { home })}
      data-testid="repair-form"
    >
      <input type="hidden" name="repairId" value={id} />
      {repair.cost === null ? null : (
        <div className="max-w-48">
          <CostField of={repair} error={wrong === "amount" ? t("problem.amount") : undefined} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {step === "todo" ? (
          <SubmitButton
            name="step"
            value="in_progress"
            variant="secondary"
            testId="start-repair"
            pendingLabel={t("saving")}
          >
            {t("start")}
          </SubmitButton>
        ) : repair.cost === null ? null : (
          <SubmitButton variant="secondary" testId="save-repair" pendingLabel={t("saving")}>
            {t("save")}
          </SubmitButton>
        )}
        {step === "closed" ? (
          <SubmitButton name="step" value="in_progress" variant="ghost" testId="again-repair">
            {t("again")}
          </SubmitButton>
        ) : (
          <SubmitButton
            name="step"
            value="closed"
            testId="finish-repair"
            pendingLabel={t("saving")}
          >
            {t("finish")}
          </SubmitButton>
        )}
        <Answer t={t} answer={answer} />
      </div>
      {wrong && wrong !== "amount" ? <Alert>{t(`problem.${wrong}`)}</Alert> : null}
    </form>
  );
}

function Answer({
  t,
  answer,
}: {
  t: ReturnType<typeof useTranslations<"repairs">>;
  answer: RepairAnswer | null;
}) {
  return (
    <p role="status" className="text-sm font-semibold text-success-soft-foreground">
      {answer?.ok ? t(answer.billed ? "savedBilled" : "saved") : null}
    </p>
  );
}
