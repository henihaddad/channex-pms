"use client";

import { useActionState, useId, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Alert,
  announce,
  Button,
  Checkbox,
  Field,
  KeptForm,
  Select,
  SubmitButton,
  TextareaField,
} from "@/components/ui";
import type { ReportablePlace } from "@/server/maintenance";
import { changeIssueAction, reportIssueAction, type RepairAnswer } from "./maintenance.actions";

/** What a form about one repair starts from. */
export interface RepairDraft {
  id: string;
  place: string;
  stands: "waiting" | "in_progress" | "closed";
  assigneeId: string | null;
  vendor: string | null;
  outcome: string | null;
  /** The cost the way somebody types it, and the currency it is in. */
  cost: string;
  currency: string;
  /** Its cost is with the owner's expenses already: it is changed there. */
  billed: boolean;
  /** Null where the listing has no owner to ask; else whether they pay repairs, as agreed. */
  agreed: boolean | null;
  ownerPays: boolean;
}

/** The change, and what a screen reader hears about it: the row it is about is drawn anew. */
function useChange() {
  return useActionState(async (prev: RepairAnswer, fd: FormData) => {
    const said = await changeIssueAction(prev, fd);
    if (said.ok) announce(said.ok);
    return said;
  }, {});
}

const at = (answer: RepairAnswer, field: string) =>
  answer.field === field ? answer.error : undefined;

function Refused({ answer }: { answer: RepairAnswer }) {
  return answer.error && !answer.field ? <Alert tone="error">{answer.error}</Alert> : null;
}

/** What was done and what it cost: the two things everybody who finishes a repair writes down. */
function DoneFields({ draft, answer }: { draft: RepairDraft; answer: RepairAnswer }) {
  const t = useTranslations("maintenance");
  const id = useId();
  return (
    <>
      <TextareaField
        id={`${id}-outcome`}
        name="outcome"
        label={t("outcome")}
        rows={2}
        maxLength={2000}
        defaultValue={draft.outcome}
        error={at(answer, "outcome")}
        className="sm:col-span-2"
      />
      {draft.billed ? null : (
        <Field
          id={`${id}-cost`}
          name="cost"
          label={t("cost")}
          required={false}
          inputMode="decimal"
          defaultValue={draft.cost}
          unit={draft.currency}
          error={at(answer, "cost")}
        />
      )}
    </>
  );
}

/** For whoever runs the board (persona: operations coordinator): who gets it, how far it is, who pays. */
export function OfficeForm({
  draft,
  people,
}: {
  draft: RepairDraft;
  /** Who can be given a repair; empty for somebody who may not give one. */
  people: Array<{ id: string; label: string }>;
}) {
  const t = useTranslations("maintenance");
  const [open, setOpen] = useState(false);
  const [answer, change] = useChange();
  const id = useId();
  if (!open)
    return (
      <Button
        variant="secondary"
        size="sm"
        aria-label={t("updateOf", { place: draft.place })}
        onClick={() => setOpen(true)}
        data-testid="update-issue"
      >
        {t("update")}
      </Button>
    );
  return (
    <KeptForm
      action={change}
      className="grid gap-4 rounded-xl bg-background p-4 sm:grid-cols-2"
      data-testid="issue-change"
    >
      <input type="hidden" name="issueId" value={draft.id} />
      {people.length > 0 ? (
        <Select
          id={`${id}-who`}
          name="assigneeId"
          label={t("give.label")}
          defaultValue={draft.assigneeId ?? ""}
          error={at(answer, "assigneeId")}
        >
          <option value="">{t("give.nobody")}</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Select>
      ) : null}
      <Field
        id={`${id}-vendor`}
        name="vendor"
        label={t("give.company")}
        required={false}
        defaultValue={draft.vendor ?? ""}
      />
      <Select
        id={`${id}-state`}
        name="state"
        label={t("stands.label")}
        defaultValue={draft.stands === "waiting" ? "open" : draft.stands}
      >
        <option value="open">{t("stands.waiting")}</option>
        <option value="in_progress">{t("stands.in_progress")}</option>
        <option value="closed">{t("stands.closed")}</option>
      </Select>
      <DoneFields draft={draft} answer={answer} />
      {draft.agreed !== null && !draft.billed ? (
        <div className="flex flex-col gap-1 sm:col-span-2">
          <Checkbox name="ownerPays" defaultChecked={draft.ownerPays}>
            {t("pays.owner")}
          </Checkbox>
          <p className="text-xs text-muted">{t(draft.agreed ? "pays.agreed" : "pays.notAgreed")}</p>
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <Refused answer={answer} />
      </div>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <SubmitButton size="sm" pendingLabel={t("saving")} testId="save-issue">
          {t("save")}
        </SubmitButton>
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          {t("cancel")}
        </Button>
      </div>
    </KeptForm>
  );
}

/** A repair that was done and is not: back to the list. */
export function ReopenForm({ id }: { id: string }) {
  const t = useTranslations("maintenance");
  const [, change] = useChange();
  return (
    <KeptForm action={change}>
      <input type="hidden" name="issueId" value={id} />
      <input type="hidden" name="state" value="open" />
      <SubmitButton variant="ghost" size="sm" pendingLabel={t("saving")} testId="reopen-issue">
        {t("reopen")}
      </SubmitButton>
    </KeptForm>
  );
}

/** For the person who repairs (persona: contractor), on a phone at the door: two steps, big buttons. */
export function MyJobForm({ draft }: { draft: RepairDraft }) {
  const t = useTranslations("maintenance");
  const [finishing, setFinishing] = useState(draft.stands === "in_progress");
  const [answer, change] = useChange();
  if (!finishing)
    return (
      <div className="flex flex-wrap gap-2">
        <KeptForm action={change}>
          <input type="hidden" name="issueId" value={draft.id} />
          <input type="hidden" name="state" value="in_progress" />
          <SubmitButton pendingLabel={t("saving")} testId="start-job">
            {t("mine.start")}
          </SubmitButton>
        </KeptForm>
        <Button variant="secondary" onClick={() => setFinishing(true)} data-testid="finish-job">
          {t("mine.finished")}
        </Button>
      </div>
    );
  return (
    <KeptForm
      action={change}
      className="grid gap-4 rounded-xl bg-background p-4 sm:grid-cols-2"
      aria-label={t("mine.finish")}
      data-testid="finish-form"
    >
      <input type="hidden" name="issueId" value={draft.id} />
      <input type="hidden" name="state" value="closed" />
      <DoneFields draft={draft} answer={answer} />
      <div className="sm:col-span-2">
        <Refused answer={answer} />
      </div>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <SubmitButton pendingLabel={t("saving")} testId="job-done">
          {t("mine.finished")}
        </SubmitButton>
        {draft.stands === "waiting" ? (
          <Button variant="ghost" onClick={() => setFinishing(false)}>
            {t("cancel")}
          </Button>
        ) : null}
      </div>
    </KeptForm>
  );
}

const KINDS = [
  "general",
  "plumbing",
  "electricity",
  "heating",
  "appliance",
  "furniture",
  "internet",
  "locks",
  "pool",
] as const;

/** Somebody of the team saw it, or heard it from a guest on the phone. */
export function ReportForm({
  places,
  mayBlock,
}: {
  places: ReportablePlace[];
  /** Nights off sale go to every channel: only for whoever may block them. */
  mayBlock: boolean;
}) {
  const t = useTranslations("maintenance");
  const [answer, report] = useActionState(reportIssueAction, {});
  return (
    <KeptForm
      action={report}
      done={answer.ok ? answer : undefined}
      className="flex flex-col gap-4"
      data-testid="issue-form"
    >
      {answer.ok ? <Alert tone="success">{answer.ok}</Alert> : null}
      {answer.error ? <Alert tone="error">{answer.error}</Alert> : null}
      <Select name="unit" label={t("report.where")} required>
        {places.map((u) => (
          <option key={u.id} value={`${u.propertyId}:${u.id}`}>
            {u.name === u.propertyTitle ? u.propertyTitle : `${u.propertyTitle} · ${u.name}`}
          </option>
        ))}
      </Select>
      <TextareaField
        name="description"
        label={t("report.what")}
        required
        rows={3}
        maxLength={2000}
      />
      <div className="grid grid-cols-2 gap-3">
        <Select name="severity" label={t("report.urgency")} defaultValue="normal">
          {(["low", "normal", "high", "urgent"] as const).map((s) => (
            <option key={s} value={s}>
              {t(`severity.${s}`)}
            </option>
          ))}
        </Select>
        <Select name="category" label={t("report.kind")} defaultValue="general">
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`kind.${k}`)}
            </option>
          ))}
        </Select>
      </div>
      {mayBlock ? (
        <div className="group/off flex flex-col gap-3">
          <Checkbox name="blocksAvailability">{t("report.off")}</Checkbox>
          <Field
            name="nights"
            type="number"
            min={1}
            max={365}
            inputMode="numeric"
            label={t("report.nights")}
            defaultValue={3}
            className="hidden max-w-52 group-has-[:checked]/off:flex"
          />
        </div>
      ) : null}
      <SubmitButton pendingLabel={t("report.sending")} testId="report-issue">
        {t("report.send")}
      </SubmitButton>
    </KeptForm>
  );
}
