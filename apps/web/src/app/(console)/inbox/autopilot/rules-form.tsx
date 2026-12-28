"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { AUTOPILOT_TOPICS, type AutopilotSettings, type AutopilotTopic } from "@pms/core";
import { isOffered, OFFERS_HREF } from "@/components/autopilot-text";
import { ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import { Alert, announce, Button, Card, Input, Label, Select } from "@/components/ui";
import { saveRulesAction, type AutopilotRulesInput } from "./autopilot.actions";

const WAITS = [0, 1, 2, 5, 10, 15, 30, 60];
const box = "h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent";

/** What it may do without a person, in one form with one button (spec 09 §9.11, AP-4). */
export function RulesForm({
  settings,
  covered,
  listings,
}: {
  settings: AutopilotSettings;
  /** On how many listings each topic is written down. */
  covered: Record<AutopilotTopic, number>;
  listings: number;
}) {
  const t = useTranslations("autopilot");
  const [rules, setRules] = useState<AutopilotRulesInput>({
    topics: [...settings.topics],
    hours: settings.hours,
    waitMinutes: settings.waitMinutes,
    openIssues: settings.openIssues,
    acknowledge: settings.acknowledge,
    otherLanguage: settings.otherLanguage,
    signature: settings.signature,
  });
  const [note, setNote] = useState<"saved" | "failed" | null>(null);
  const [busy, start] = useTransition();
  const set = (change: Partial<AutopilotRulesInput>) => {
    setRules((r) => ({ ...r, ...change }));
    setNote(null);
  };
  const toggle = (topic: AutopilotTopic) =>
    set({
      topics: AUTOPILOT_TOPICS.filter((x) =>
        x === topic ? !rules.topics.includes(x) : rules.topics.includes(x),
      ),
    });
  const save = () =>
    start(async () => {
      const r = await saveRulesAction(rules).catch(() => null);
      const next = r?.ok ? "saved" : "failed";
      setNote(next);
      announce(t(next));
    });
  const coverage = (topic: AutopilotTopic): string =>
    covered[topic] === listings
      ? t("rules.everywhere")
      : covered[topic] === 0
        ? t(isOffered(topic) ? "rules.notOffered" : "rules.nowhere")
        : t("rules.covered", { n: covered[topic], total: listings });
  const flag = (key: "openIssues" | "acknowledge" | "otherLanguage") => (
    <label className="flex items-start gap-2.5 text-sm">
      <input
        type="checkbox"
        className={box}
        checked={rules[key]}
        onChange={(e) => set({ [key]: e.target.checked })}
        data-testid={`rule-${key}`}
      />
      <span>{t(`rules.${key}`)}</span>
    </label>
  );

  return (
    <Card id="rules" title={t("rules.title")} description={t("rules.sub")}>
      <ReadOnly unless="automation:manage">
        {" "}
        <form
          data-testid="autopilot-rules"
          className="flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <fieldset>
            <legend className="text-sm font-semibold">{t("rules.topics")}</legend>
            <ul className="mt-2 flex flex-col">
              {AUTOPILOT_TOPICS.map((topic) => (
                <li key={topic}>
                  <label className="flex items-center gap-2.5 py-1.5 text-sm pointer-coarse:min-h-11">
                    <input
                      type="checkbox"
                      className={box}
                      checked={rules.topics.includes(topic)}
                      onChange={() => toggle(topic)}
                      data-testid={`topic-${topic}`}
                    />
                    <span className="min-w-0 flex-1">{t(`topics.${topic}`)}</span>
                    <span
                      className={
                        covered[topic] === listings
                          ? "text-xs text-muted"
                          : "text-xs text-warning-soft-foreground"
                      }
                    >
                      {coverage(topic)}
                    </span>
                  </label>
                  {isOffered(topic) && covered[topic] === 0 ? (
                    <Link
                      href={OFFERS_HREF}
                      className="ms-7 -mt-1 mb-1 inline-block text-xs font-semibold text-accent hover:underline"
                    >
                      {t("rules.offer")}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-semibold">{t("rules.hours")}</legend>
            <label className="flex items-center gap-2.5 text-sm">
              <input
                type="radio"
                name="hours"
                className="size-4.5 accent-accent"
                checked={rules.hours === null}
                onChange={() => set({ hours: null })}
              />
              {t("rules.always")}
            </label>
            <label className="flex items-center gap-2.5 text-sm">
              <input
                type="radio"
                name="hours"
                className="size-4.5 accent-accent"
                checked={rules.hours !== null}
                onChange={() => set({ hours: { from: "20:00", to: "08:00" } })}
                data-testid="rule-hours"
              />
              {t("rules.only")}
            </label>
            {rules.hours ? (
              <div className="flex items-center gap-2.5 ps-7 text-sm">
                <Input
                  type="time"
                  required
                  aria-label={t("rules.from")}
                  value={rules.hours.from}
                  onChange={(e) =>
                    set({ hours: { to: "08:00", ...rules.hours, from: e.target.value } })
                  }
                  className="w-32"
                />
                {t("rules.and")}
                <Input
                  type="time"
                  required
                  aria-label={t("rules.to")}
                  value={rules.hours.to}
                  onChange={(e) =>
                    set({ hours: { from: "20:00", ...rules.hours, to: e.target.value } })
                  }
                  className="w-32"
                />
              </div>
            ) : null}
            <p className="text-xs text-muted">{t("rules.hoursNote")}</p>
          </fieldset>

          <Select
            label={t("rules.wait")}
            description={t("rules.waitNote")}
            value={String(rules.waitMinutes)}
            onChange={(v) => set({ waitMinutes: Number(v) })}
            testId="rule-wait"
          >
            {[...new Set([...WAITS, settings.waitMinutes])]
              .sort((a, b) => a - b)
              .map((minutes) => (
                <option key={minutes} value={minutes}>
                  {t("rules.waitOption", { minutes })}
                </option>
              ))}
          </Select>

          <fieldset className="flex flex-col gap-2.5">
            <legend className="mb-2 text-sm font-semibold">{t("rules.trouble")}</legend>
            {flag("acknowledge")}
            {flag("openIssues")}
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-semibold">{t("rules.language")}</legend>
            {flag("otherLanguage")}
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="autopilot-signature">{t("rules.signature")}</Label>
            <Input
              id="autopilot-signature"
              value={rules.signature}
              maxLength={200}
              onChange={(e) => set({ signature: e.target.value })}
              aria-describedby="autopilot-signature-hint"
            />
            <p id="autopilot-signature-hint" className="text-xs text-muted">
              {t("rules.signatureHint")}
            </p>
            {rules.signature === "" ? (
              <p className="text-xs text-muted">
                “{t("rules.signatureExample")}”{" "}
                <button
                  type="button"
                  className="font-semibold text-accent hover:underline"
                  onClick={() => set({ signature: t("rules.signatureExample") })}
                >
                  {t("rules.useExample")}
                </button>
              </p>
            ) : null}
          </div>

          {note === "failed" ? <Alert>{t("failed")}</Alert> : null}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy} data-testid="save-rules">
              {busy ? t("rules.saving") : t("rules.save")}
            </Button>
            {note === "saved" ? (
              <span className="text-sm font-semibold text-success-soft-foreground">
                {t("saved")}
              </span>
            ) : null}
          </div>
        </form>
      </ReadOnly>
    </Card>
  );
}
