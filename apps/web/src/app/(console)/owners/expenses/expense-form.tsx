"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Alert, announce, Field, Label, Select, SubmitButton } from "@/components/ui";
import { createExpenseAction } from "../owners.actions";
import { sendReceipt } from "./send-receipt";

const CATEGORIES = ["cleaning", "consumables", "maintenance", "linen", "other"] as const;

/** One expense with its receipt. What was typed stays when something is wrong with it. */
export function ExpenseForm({
  properties,
  today,
  fourEyes,
}: {
  properties: Array<{ id: string; title: string; currency: string }>;
  today: string;
  fourEyes: boolean;
}) {
  const t = useTranslations("expenses");
  const router = useRouter();
  const [propertyId, setPropertyId] = useState(properties[0]?.id ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="expense-form"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        const receipt = fd.get("receipt");
        fd.delete("receipt");
        setProblem(null);
        start(async () => {
          const made = await createExpenseAction(fd).catch(() => null);
          if (!made?.ok) return setProblem(t(`problem.${made?.code ?? "failed"}`));
          const paper = receipt instanceof File && receipt.size > 0 ? receipt : null;
          const kept = !paper || (await sendReceipt({ id: made.id, propertyId }, paper));
          form.reset();
          if (kept) announce(t("saved"));
          else setProblem(t("receiptFailed"));
          router.refresh();
        });
      }}
    >
      <Select
        label={t("property")}
        name="propertyId"
        value={propertyId}
        onChange={(id) => setPropertyId(id)}
      >
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </Select>
      <Field label={t("date")} name="date" type="date" defaultValue={today} />
      <Select label={t("categoryLabel")} name="category" defaultValue="maintenance">
        {CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {t(`category.${c}`)}
          </option>
        ))}
      </Select>
      <Field label={t("description")} name="description" />
      <Field label={t("vendor")} name="vendor" required={false} />
      <Field
        label={t("amount", {
          currency: properties.find((p) => p.id === propertyId)?.currency ?? "",
        })}
        name="amount"
        inputMode="decimal"
      />
      <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          name="rebillable"
          defaultChecked
          className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
        />
        {t("billOwner")}
      </label>
      <Field label={t("reason")} name="rebillReason" required={false} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="receipt">{t("receipt")}</Label>
        <input
          id="receipt"
          type="file"
          name="receipt"
          accept="image/*,application/pdf"
          aria-describedby="receipt-hint"
          className="block w-full text-sm text-muted file:me-3 file:cursor-pointer file:rounded-full file:border file:border-border-control file:bg-surface file:px-3.5 file:py-1.5 file:text-sm file:font-semibold file:text-foreground"
        />
        <p id="receipt-hint" className="text-xs text-muted">
          {t("receiptHint")}
        </p>
      </div>
      {problem ? <Alert>{problem}</Alert> : null}
      <div>
        <SubmitButton testId="create-expense" disabled={saving} pendingLabel={t("sending")}>
          {saving ? t("sending") : t("save")}
        </SubmitButton>
      </div>
      {fourEyes ? <p className="text-xs text-muted">{t("fourEyes")}</p> : null}
    </form>
  );
}
