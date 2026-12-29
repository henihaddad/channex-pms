"use client";

import { useId, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { RepairStep } from "@pms/core";
import { parseAmount } from "@pms/core";
import { priceInput } from "@/components/calendar-price";
import { GuestsThere } from "@/components/guests-there";
import { Button, Chip, FieldError, Figure, Label, TextareaField } from "@/components/ui";
import { elapsed } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { MyRepair } from "@/server/repairs";
import { MyPhotos } from "./clean-photos";
import { Directions, GetIn } from "./phone";

export interface RepairDone {
  state: RepairStep;
  outcome?: string;
  costMinor?: number;
}

/** One repair (spec 08 §8.7): what is broken, whether guests are in, and two things to say about it. */
export function RepairCard({
  r,
  nowMs,
  photosAt,
  onStep,
}: {
  r: MyRepair;
  nowMs: number;
  /** Where the office shows the photos of what is broken. */
  photosAt: string;
  onStep: (step: RepairDone) => void;
}) {
  const t = useTranslations("cleaner.repair");
  const ts = useTranslations("operations.severity");
  const locale = useLocale();
  const [finishing, setFinishing] = useState(false);
  const closed = r.state === "closed";
  return (
    <section
      className="flex flex-col gap-3 rounded-card border border-default bg-surface p-4 shadow-sm"
      data-testid="my-repair"
      data-repair={r.id}
      data-state={r.state}
    >
      <div>
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <Chip size="sm" color={closed ? "success" : "info"}>
            {t(`state.${r.state}`)}
          </Chip>
          {!closed && (r.severity === "urgent" || r.severity === "high") ? (
            <Chip size="sm" color={r.severity === "urgent" ? "danger" : "warning"}>
              {ts(r.severity)}
            </Chip>
          ) : null}
          <span>{t("reported", { ago: elapsed(r.createdAt, new Date(nowMs), locale) })}</span>
        </p>
        <h3 className="mt-1.5 text-xl font-bold">
          <bdi>{placeName(r.propertyTitle, r.unitName)}</bdi>
        </h3>
        <p className="mt-1 text-base leading-relaxed whitespace-pre-line" dir="auto">
          {r.description}
        </p>
      </div>
      <MyPhotos photos={r.photos} of={r.description} at={photosAt} zone={r.zone} />
      {closed ? (
        r.outcome ? (
          <p className="text-xs text-muted" dir="auto">
            {r.outcome}
          </p>
        ) : null
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3">
            {r.stays ? (
              <GuestsThere stays={r.stays} zone={r.zone} nowMs={nowMs} />
            ) : (
              <p className="text-sm text-muted">{t("askRoom")}</p>
            )}
            <Directions address={r.address} />
          </div>
          <GetIn ways={r.waysIn} />
          {finishing ? (
            <Finish r={r} onStep={onStep} onCancel={() => setFinishing(false)} />
          ) : (
            <div className="flex flex-col gap-2">
              {r.state === "in_progress" ? null : (
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  onClick={() => onStep({ state: "in_progress" })}
                  data-testid="repair-start"
                >
                  {t("start")}
                </Button>
              )}
              <Button
                variant={r.state === "in_progress" ? "primary" : "secondary"}
                size="lg"
                className="w-full"
                onClick={() => setFinishing(true)}
                data-testid="repair-finish"
              >
                {t("fixed")}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Finish({
  r,
  onStep,
  onCancel,
}: {
  r: MyRepair;
  onStep: (step: RepairDone) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("cleaner.repair");
  const locale = useLocale();
  const costId = useId();
  const [cost, setCost] = useState(priceInput(r.costMinor ?? undefined, r.currency, locale));
  const [bad, setBad] = useState(false);
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const outcome = String(new FormData(e.currentTarget).get("outcome") ?? "").trim();
    const written = cost.trim();
    // read here, where a mistake can still be put right: the office may hear of it hours later
    const costMinor = written === "" ? null : parseAmount(written, r.currency);
    if (written !== "" && costMinor === null) {
      setBad(true);
      return document.getElementById(costId)?.focus();
    }
    onStep({
      state: "closed",
      ...(outcome ? { outcome } : {}),
      ...(costMinor === null ? {} : { costMinor }),
    });
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-3" data-testid="repair-finish-form">
      <TextareaField
        id={`outcome-${r.id}`}
        name="outcome"
        label={t("outcome")}
        rows={2}
        maxLength={2000}
        defaultValue={r.outcome}
      />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={costId}>{t("cost", { currency: r.currency })}</Label>
        <Figure
          id={costId}
          label={t("cost", { currency: r.currency })}
          value={cost}
          onChange={(v) => {
            setCost(v);
            setBad(false);
          }}
          bad={bad}
          describedBy={bad ? `${costId}-err` : `${costId}-hint`}
          className="h-11 w-full"
          testId="repair-cost"
        />
        {bad ? (
          <FieldError id={`${costId}-err`}>
            {t("costBad", { example: priceInput(4550, "EUR", locale) })}
          </FieldError>
        ) : (
          <p id={`${costId}-hint`} className="text-xs text-muted">
            {t("costHint")}
          </p>
        )}
      </div>
      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="w-full"
        data-testid="repair-send"
      >
        {t("send")}
      </Button>
      <Button type="button" variant="ghost" size="lg" className="w-full" onClick={onCancel}>
        {t("notYet")}
      </Button>
    </form>
  );
}
