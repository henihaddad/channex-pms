"use client";

import { useEffect, useOptimistic, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { HOUSE_ASKS, type AutoAnswer, type HouseAsk } from "@pms/core";
import type { PropertyAnswerSettings } from "@pms/db";
import { Button, Card, Chip, Segmented, Select, Switch } from "@/components/ui";
import type { Change } from "@/components/use-change";
import Link from "@/components/link";
import { autoAnswerAction, copyAnswersAction, houseAnswerAction } from "../../inbox.actions";
import { AnswerRules } from "./answer-rules";
import { useFirst } from "./use-first";

const MINUTES = [1, 5, 10, 15, 30, 60] as const;

/** Which place a link has asked for last: saving something takes the `#` off the address again. */
function askedLast() {
  let place: string | null = null;
  return {
    subscribe: (told: () => void) => {
      window.addEventListener("hashchange", told);
      return () => window.removeEventListener("hashchange", told);
    },
    read: () => (place = /^#answers-(.+)$/.exec(window.location.hash)?.[1] ?? place),
  };
}
const nobodyAsked = () => null;

/** The place that a link asks for (`#answers-<id>`): it opens, however long the list is. */
function usePlaceAsked(): string | null {
  const [{ subscribe, read }] = useState(askedLast);
  const asked = useSyncExternalStore(subscribe, read, nobodyAsked);
  useEffect(() => {
    if (asked) document.getElementById(`answers-${asked}`)?.scrollIntoView({ block: "center" });
  }, [asked]);
  return asked;
}

/**
 * What a property answers by itself (spec 09 §9.2a, §9.2b): whether the guide's answers may leave
 * without a person, when, after how long and which of them, and the few questions a guide rarely
 * holds, answered once. Each change is saved as it is made, and one property's answers can be given
 * to all the others.
 */
export function AnswerSettings({
  properties,
  may,
  busy,
  change,
}: {
  properties: PropertyAnswerSettings[];
  may: boolean;
  busy: boolean;
  change: Change;
}) {
  const t = useTranslations("replies.settings");
  const tr = useTranslations("replies");
  const tp = useTranslations("perPlace");
  const asked = usePlaceAsked();
  // shown at once, and back to what it was by itself when it could not be saved
  const [rows, put] = useOptimistic(properties, (all, row: PropertyAnswerSettings) =>
    all.map((r) => (r.id === row.id ? row : r)),
  );
  const [first, more] = useFirst(rows, asked ? rows.length : 8);

  const save = (
    row: PropertyAnswerSettings,
    next: PropertyAnswerSettings,
    send: (to: PropertyAnswerSettings) => Promise<unknown>,
  ) =>
    change(() => send(next), tp("saved", { place: row.title }), {
      meanwhile: () => put(next),
      back: () => send(row),
    });
  const setAuto = (row: PropertyAnswerSettings, autoAnswer: AutoAnswer) =>
    save(row, { ...row, autoAnswer }, (to) => {
      const { on, minutes, hours, keep } = to.autoAnswer;
      return autoAnswerAction({ propertyId: row.id, on, minutes, hours, keep: [...keep] });
    });
  const setHouse = (row: PropertyAnswerSettings, ask: HouseAsk, answer: "yes" | "no" | null) => {
    const houseAnswers = { ...row.houseAnswers };
    if (answer) houseAnswers[ask] = answer;
    else delete houseAnswers[ask];
    save(row, { ...row, houseAnswers }, (to) =>
      houseAnswerAction({ propertyId: row.id, ask, answer: to.houseAnswers[ask] ?? null }),
    );
  };
  const copy = (row: PropertyAnswerSettings) => {
    let n = 0;
    change(
      async () => {
        n = await copyAnswersAction({ fromPropertyId: row.id });
      },
      () => t("copied", { n }),
    );
  };

  return (
    <Card id="answers" title={t("title")} description={t("lead")} data-testid="answer-settings">
      <ul className="-mt-1 divide-y divide-default">
        {first.map((row) => {
          const given = HOUSE_ASKS.filter((k) => row.houseAnswers[k]);
          const { on, hours } = row.autoAnswer;
          // with neither a guide nor an answer of its own, it has nothing to say by itself
          const able = row.guide || given.length > 0;
          return (
            <li key={row.id}>
              <details
                className="group"
                open={rows.length === 1 || asked === row.id}
                data-testid="answer-property"
                data-on={on ? "1" : "0"}
              >
                <summary className="flex cursor-pointer list-none items-center gap-3 py-2.5 text-sm pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                  <span
                    aria-hidden="true"
                    className="text-muted transition-transform group-open:rotate-90 rtl:group-open:-rotate-90"
                  >
                    ›
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate font-semibold" dir="auto">
                      {row.title}
                    </strong>
                    <span className="block truncate text-xs text-muted">
                      {[
                        ...(on && hours ? [t("between", { from: hours.from, to: hours.to })] : []),
                        ...given.map((k) =>
                          t("given", { ask: tr(`asks.${k}`), answer: row.houseAnswers[k] ?? "no" }),
                        ),
                      ].join(" · ") || t("noneGiven")}
                    </span>
                  </span>
                  <Chip size="sm" color={on && able ? "success" : "default"}>
                    {!on
                      ? t("youSend")
                      : able
                        ? t("byItself", { n: row.autoAnswer.minutes })
                        : t("needsGuide")}
                  </Chip>
                </summary>
                <div
                  id={`answers-${row.id}`}
                  className="flex scroll-mt-24 flex-col gap-3 pb-4 ps-5"
                >
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                    <Switch
                      checked={on}
                      disabled={!may}
                      onChange={(to) => setAuto(row, { ...row.autoAnswer, on: to })}
                      description={t("autoHint")}
                      className="min-w-60 flex-1"
                      testId="auto-answer"
                    >
                      {t("auto")}
                    </Switch>
                    {on ? (
                      <Select
                        aria-label={t("after")}
                        value={String(row.autoAnswer.minutes)}
                        disabled={!may}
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
                  {on ? (
                    <AnswerRules
                      set={row.autoAnswer}
                      may={may}
                      onChange={(to) => setAuto(row, to)}
                    />
                  ) : null}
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
                            { value: "unset", label: t("ask"), disabled: !may },
                            { value: "no", label: t("no"), disabled: !may },
                            { value: "yes", label: t("yes"), disabled: !may },
                          ]}
                          testId={`house-${k}`}
                        />
                      </li>
                    ))}
                  </ul>
                  {may && rows.length > 1 ? (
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
      {more}
      <p className="mt-3 text-xs text-muted">{t("limits")}</p>
    </Card>
  );
}
