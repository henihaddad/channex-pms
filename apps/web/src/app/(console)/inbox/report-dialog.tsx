"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { ProblemKind } from "@pms/core";
import { Alert, Button, Dialog, Input, Select, Textarea } from "@/components/ui";
import { reportProblemAction } from "./inbox.actions";

const SEVERITIES = ["low", "normal", "high", "urgent"] as const;
type Severity = (typeof SEVERITIES)[number];
/** How soon somebody has to be there, for each thing guests report. */
const HOW_SOON: Record<ProblemKind, Severity> = {
  danger: "urgent",
  locked_out: "urgent",
  power: "urgent",
  water: "urgent",
  hot_water: "high",
  heating: "high",
  internet: "high",
  pests: "high",
  cleanliness: "high",
  noise: "normal",
  broken: "normal",
};

/**
 * A guest's message becomes a repair job (spec 09 §9.2a): the room and the stay come from the
 * booking, the words from the guest, and the conversation hears when it is fixed.
 */
export function ReportDialog({
  open,
  onClose,
  onDone,
  threadId,
  propertyId,
  problem,
  quote,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  threadId: string;
  propertyId: string;
  problem: ProblemKind;
  quote: string;
}) {
  const t = useTranslations("replies");
  const [category, setCategory] = useState(t(`problems.${problem}`));
  const [severity, setSeverity] = useState<Severity>(HOW_SOON[problem]);
  const [description, setDescription] = useState(quote);
  const [error, setError] = useState(false);
  const [busy, start] = useTransition();
  const save = () => {
    setError(false);
    start(async () => {
      try {
        await reportProblemAction({ threadId, propertyId, category, severity, description });
        onDone();
      } catch {
        setError(true);
      }
    });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("report.title")}
      description={t("report.lead")}
      testId="report-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={save}
            disabled={busy || category.trim() === "" || description.trim() === ""}
            aria-busy={busy || undefined}
            data-testid="save-problem"
          >
            {busy ? t("report.saving") : t("report.save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          {t("report.what")}
          <Input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} />
        </label>
        <Select
          label={t("report.howSoon")}
          value={severity}
          onChange={(v) => setSeverity(v as Severity)}
          testId="problem-severity"
        >
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {t(`report.severity.${s}`)}
            </option>
          ))}
        </Select>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          {t("report.words")}
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            maxLength={2000}
            dir="auto"
            className="font-normal"
          />
        </label>
        {error ? <Alert>{t("failed")}</Alert> : null}
      </div>
    </Dialog>
  );
}
