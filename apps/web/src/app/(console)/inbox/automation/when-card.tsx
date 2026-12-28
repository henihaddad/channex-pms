"use client";

import { useTranslations } from "next-intl";
import { isNeeded, MOMENTS, type AutomationTrigger } from "@pms/core";
import { Card, Checkbox, Field, Select } from "@/components/ui";
import { PHASES } from "@/components/automatic/words";
import { movedTo, night, type MessageForm } from "./draft-form";

/** The hours of a message as somebody chooses them; a half-typed hour is not taken yet. */
function Hour({
  name,
  label,
  value,
  onChange,
  disabled,
}: {
  name: string;
  label: string;
  value: string;
  onChange: (time: string) => void;
  disabled: boolean;
}) {
  return (
    <Field
      name={name}
      label={label}
      type="time"
      value={value}
      onChange={(v) => {
        if (v) onChange(v);
      }}
      disabled={disabled}
      className="w-32"
    />
  );
}

/** What it is called, and at which moment of a stay it goes. */
export function WhenCard({
  form,
  set,
  disabled,
  wrong,
}: {
  form: MessageForm;
  set: (change: Partial<MessageForm>) => void;
  disabled: boolean;
  /** What is wrong with a part, in words. */
  wrong: (what: "name" | "days" | "time" | "hours") => string | null;
}) {
  const t = useTranslations("automatic");
  const te = useTranslations("automatic.editor");
  const spec = MOMENTS[form.trigger];
  const asked = form.trigger === "message_outside_hours";
  const needed = isNeeded({
    trigger: form.trigger,
    conditions: { freeBefore: form.freeBefore, freeAfter: form.freeAfter },
  });
  const answers = asked || form.trigger === "inquiry_received";
  const quiet = form.quiet ?? night(form.trigger);
  return (
    <Card className="flex flex-col gap-5">
      <Field
        name="name"
        label={te("name")}
        value={form.name}
        onChange={(name) => set({ name })}
        {...(form.name === "" ? {} : { dir: "auto" as const })}
        maxLength={80}
        disabled={disabled}
        description={te("nameHint")}
        error={wrong("name")}
        testId="message-name"
      />
      <Select
        label={te("when")}
        value={form.trigger}
        disabled={disabled}
        onChange={(v) => set(movedTo(form, v as AutomationTrigger))}
        options={PHASES.flatMap((ph) =>
          ph.triggers.map((trigger) => ({
            value: trigger,
            label: t(`moments.${trigger}`),
            group: t(`phases.${ph.key}`),
          })),
        )}
        description={t(`about.${form.trigger}`)}
        testId="message-moment"
      />
      {spec.days || spec.time ? (
        <div className="flex flex-wrap items-start gap-3">
          {spec.days ? (
            <Field
              name="days"
              label={te(
                form.trigger === "after_arrival" || form.trigger === "after_departure"
                  ? "daysAfter"
                  : "daysBefore",
              )}
              type="number"
              inputMode="numeric"
              min={spec.days.min}
              max={spec.days.max}
              value={form.days}
              onChange={(days) => set({ days })}
              disabled={disabled}
              error={wrong("days")}
              className="w-32"
              testId="message-days"
            />
          ) : null}
          {spec.time ? (
            <Hour
              name="time"
              label={te("time")}
              value={form.time}
              onChange={(time) => set({ time })}
              disabled={disabled}
            />
          ) : null}
        </div>
      ) : null}
      {asked ? null : (
        <Checkbox
          checked={form.quiet !== null}
          onChange={(on) => set({ quiet: on ? night(form.trigger) : null })}
          disabled={disabled}
          description={te("quietHint")}
          testId="message-quiet"
        >
          {te("quiet")}
        </Checkbox>
      )}
      {form.quiet ? (
        <div className="flex flex-wrap gap-3">
          <Hour
            name="quiet-from"
            label={te("from")}
            value={quiet.from}
            onChange={(from) => set({ quiet: { ...quiet, from } })}
            disabled={disabled}
          />
          <Hour
            name="quiet-to"
            label={te("to")}
            value={quiet.to}
            onChange={(to) => set({ quiet: { ...quiet, to } })}
            disabled={disabled}
          />
          {wrong("hours") ? (
            <p className="basis-full text-xs font-medium text-danger">{wrong("hours")}</p>
          ) : null}
        </div>
      ) : null}
      {answers ? null : <p className="text-xs text-muted">{t(needed ? "needed" : "friendly")}</p>}
    </Card>
  );
}
