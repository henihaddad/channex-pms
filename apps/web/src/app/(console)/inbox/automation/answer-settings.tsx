"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { HOUSE_ASKS, type HouseAsk } from "@pms/core";
import type { PropertyAnswerSettings } from "@pms/db";
import { Button, Card, Chip, Segmented, Select, Switch, useToast } from "@/components/ui";
import Link from "@/components/link";
import { autoAnswerAction, copyAnswersAction, houseAnswerAction } from "../inbox.actions";

const MINUTES = [1, 5, 10, 15, 30, 60] as const;

/**
 * What a property answers by itself (spec 09 §9.2a): whether the guide's answers may leave without
 * a person, after how long, and the few questions a guide rarely holds, answered once. Each change
 * is saved as it is made, and one property's answers can be given to all the others.
 */
export function AnswerSettings({ properties }: { properties: PropertyAnswerSettings[] }) {
  const t = useTranslations("replies.settings");
  const tr = useTranslations("replies");
  const [rows, setRows] = useState(properties);
  const [toast, show] = useToast();
  const [busy, start] = useTransition();

  const change = (
    row: PropertyAnswerSettings,
    next: PropertyAnswerSettings,
    save: () => Promise<unknown>,
  ) => {
    setRows((all) => all.map((r) => (r.id === row.id ? next : r)));
    start(async () => {
      try {
        await save();
      } catch {
        setRows((all) => all.map((r) => (r.id === row.id ? row : r)));
        show({ text: tr("failed"), error: true });
      }
    });
  };
  const setAuto = (row: PropertyAnswerSettings, autoAnswer: { on: boolean; minutes: number }) =>
    change(row, { ...row, autoAnswer }, () =>
      autoAnswerAction({ propertyId: row.id, ...autoAnswer }),
    );
  const setHouse = (row: PropertyAnswerSettings, ask: HouseAsk, answer: "yes" | "no" | null) => {
    const houseAnswers = { ...row.houseAnswers };
    if (answer) houseAnswers[ask] = answer;
    else delete houseAnswers[ask];
    change(row, { ...row, houseAnswers }, () =>
      houseAnswerAction({ propertyId: row.id, ask, answer }),
    );
  };
  const copy = (row: PropertyAnswerSettings) =>
    start(async () => {
      try {
        const n = await copyAnswersAction({ fromPropertyId: row.id });
        setRows((all) =>
          all.map((r) => ({ ...r, houseAnswers: row.houseAnswers, autoAnswer: row.autoAnswer })),
        );
        show({ text: t("copied", { n }) });
      } catch {
        show({ text: tr("failed"), error: true });
      }
    });

  return (
    <Card id="answers" title={t("title")} description={t("lead")} data-testid="answer-settings">
      <ul className="-mt-1 divide-y divide-default">
        {rows.map((row) => {
          const given = HOUSE_ASKS.filter((k) => row.houseAnswers[k]);
          // with neither a guide nor an answer of its own, it has nothing to say by itself
          const able = row.guide || given.length > 0;
          return (
            <li key={row.id}>
              <details
                className="group"
                open={rows.length === 1}
                data-testid="answer-property"
                data-on={row.autoAnswer.on ? "1" : "0"}
              >
                <summary className="flex cursor-pointer list-none items-center gap-3 py-2.5 text-sm pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                  <span
                    aria-hidden="true"
                    className="text-muted transition-transform group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90"
                  >
                    ›
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate font-semibold" dir="auto">
                      {row.title}
                    </strong>
                    <span className="block truncate text-xs text-muted">
                      {given.length === 0
                        ? t("noneGiven")
                        : given
                            .map((k) =>
                              t("given", {
                                ask: tr(`asks.${k}`),
                                answer: row.houseAnswers[k] ?? "no",
                              }),
                            )
                            .join(" · ")}
                    </span>
                  </span>
                  <Chip size="sm" color={row.autoAnswer.on && able ? "success" : "default"}>
                    {!row.autoAnswer.on
                      ? t("youSend")
                      : able
                        ? t("byItself", { n: row.autoAnswer.minutes })
                        : t("needsGuide")}
                  </Chip>
                </summary>
                <div className="flex flex-col gap-3 pb-4 ps-5">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                    <Switch
                      checked={row.autoAnswer.on}
                      onChange={(on) => setAuto(row, { ...row.autoAnswer, on })}
                      description={t("autoHint")}
                      className="min-w-60 flex-1"
                      testId="auto-answer"
                    >
                      {t("auto")}
                    </Switch>
                    {row.autoAnswer.on ? (
                      <Select
                        aria-label={t("after")}
                        value={String(row.autoAnswer.minutes)}
                        onChange={(v) => setAuto(row, { ...row.autoAnswer, minutes: Number(v) })}
                        className="w-40"
                        testId="auto-minutes"
                      >
                        {[...new Set([...MINUTES, row.autoAnswer.minutes])]
                          .sort((a, b) => a - b)
                          .map((m) => (
                            <option key={m} value={m}>
                              {t("minutes", { n: m })}
                            </option>
                          ))}
                      </Select>
                    ) : null}
                  </div>
                  {row.guide ? null : (
                    <p className="text-xs text-muted">
                      {t("noGuide")}{" "}
                      <Link
                        href={`/properties/${row.id}/guide`}
                        className="font-semibold text-foreground underline"
                      >
                        {tr("writeGuide")}
                      </Link>
                    </p>
                  )}
                  <ul className="flex flex-col gap-2">
                    {HOUSE_ASKS.map((k) => (
                      <li key={k} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm">{t(`questions.${k}`)}</span>
                        <Segmented
                          size="sm"
                          label={t(`questions.${k}`)}
                          value={row.houseAnswers[k] ?? "unset"}
                          onChange={(v) => setHouse(row, k, v === "unset" ? null : v)}
                          options={[
                            { value: "unset", label: t("ask") },
                            { value: "no", label: t("no") },
                            { value: "yes", label: t("yes") },
                          ]}
                          testId={`house-${k}`}
                        />
                      </li>
                    ))}
                  </ul>
                  {rows.length > 1 ? (
                    <div>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => copy(row)}
                        data-testid="copy-answers"
                      >
                        {t("copy", { n: rows.length - 1 })}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-muted">{t("limits")}</p>
      {toast}
    </Card>
  );
}
