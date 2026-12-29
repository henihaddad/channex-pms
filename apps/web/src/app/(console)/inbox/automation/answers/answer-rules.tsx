"use client";

import { useTranslations } from "next-intl";
import { NIGHT_HOURS, TOPIC_KEYS, type AutoAnswer } from "@pms/core";
import { Checkbox, Select } from "@/components/ui";

const HALF_HOURS = Array.from(
  { length: 48 },
  (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
);
/** Every half hour, and the one that is set where an assistant has chosen another. */
const hoursWith = (at: string) =>
  [...new Set([...HALF_HOURS, at])].sort().map((h) => ({ value: h, label: h }));

/** At which hours a place may answer by itself, and what (ANS-8); each choice is saved at once. */
export function AnswerRules({
  set,
  may,
  onChange,
}: {
  set: AutoAnswer;
  may: boolean;
  onChange: (to: AutoAnswer) => void;
}) {
  const t = useTranslations("replies.settings");
  const { hours, keep } = set;
  return (
    <>
      <div className="flex flex-col gap-3">
        <Select
          label={t("when")}
          value={hours ? "only" : "any"}
          disabled={!may}
          onChange={(v) => onChange({ ...set, hours: v === "only" ? { ...NIGHT_HOURS } : null })}
          options={[
            { value: "any", label: t("any") },
            { value: "only", label: t("only") },
          ]}
          {...(hours ? { description: t("hoursHint") } : {})}
          testId="auto-when"
        />
        {hours ? (
          <div className="flex gap-3">
            {(["from", "until"] as const).map((k) => {
              const side = k === "from" ? "from" : "to";
              return (
                <Select
                  key={k}
                  label={t(k)}
                  value={hours[side]}
                  disabled={!may}
                  onChange={(v) => onChange({ ...set, hours: { ...hours, [side]: v } })}
                  options={hoursWith(hours[side])}
                  testId={`auto-${k}`}
                />
              );
            })}
          </div>
        ) : null}
      </div>
      <fieldset>
        <legend className="text-sm font-semibold">{t("topics")}</legend>
        <p className="text-xs text-muted">{t("topicsHint")}</p>
        <div className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
          {TOPIC_KEYS.map((k) => (
            <Checkbox
              key={k}
              checked={!keep.includes(k)}
              disabled={!may}
              onChange={(on) =>
                onChange({ ...set, keep: on ? keep.filter((x) => x !== k) : [...keep, k] })
              }
              className="pointer-coarse:min-h-11"
              testId={`topic-${k}`}
            >
              {t(`topic.${k}`)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
    </>
  );
}
